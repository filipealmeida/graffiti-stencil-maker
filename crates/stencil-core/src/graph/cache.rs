//! Stable cache keys and access to retained and freshly computed outputs.

use super::{memory::outputs_bytes, types::Outputs, Engine, Value};
use std::{
    collections::{HashMap, VecDeque},
    rc::Rc,
};

const CACHE_LIMIT: usize = 1024;
const CACHE_BYTES: usize = 128 << 20;

struct Entry {
    outputs: Rc<Outputs>,
    bytes: usize,
}

pub(super) struct OutputCache {
    entries: HashMap<String, Entry>,
    order: VecDeque<String>,
    bytes: usize,
    budget: usize,
    hits: usize,
    misses: usize,
    evictions: usize,
}

impl Default for OutputCache {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            budget: CACHE_BYTES,
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }
}

impl OutputCache {
    fn refresh_tiles(&mut self) {
        // Tile previews can initialize a OnceLock after admission.
        for (key, entry) in &mut self.entries {
            if entry
                .outputs
                .iter()
                .any(|(_, v)| matches!(v, Value::Tiles(_)))
            {
                let bytes = outputs_bytes(key, &entry.outputs);
                self.bytes = self.bytes - entry.bytes + bytes;
                entry.bytes = bytes;
            }
        }
    }

    fn trim(&mut self) {
        self.refresh_tiles();
        // The latest requested/computed output must remain readable for collection.
        while self.order.len() > 1 && (self.bytes > self.budget || self.order.len() > CACHE_LIMIT) {
            let key = self.order.pop_front().unwrap();
            let entry = self.entries.remove(&key).unwrap();
            self.bytes -= entry.bytes;
            self.evictions += 1;
        }
    }

    fn get(&mut self, key: &str) -> Option<Rc<Outputs>> {
        let Some(entry) = self.entries.get(key) else {
            self.misses += 1;
            return None;
        };
        let outputs = entry.outputs.clone();
        self.hits += 1;
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_owned());
        self.trim();
        Some(outputs)
    }

    fn insert(&mut self, key: String, outputs: Rc<Outputs>) {
        let bytes = outputs_bytes(&key, &outputs);
        if let Some(old) = self.entries.insert(key.clone(), Entry { outputs, bytes }) {
            self.bytes -= old.bytes;
            self.order.retain(|k| k != &key);
        }
        self.bytes += bytes;
        self.order.push_back(key);
        self.trim();
    }

    fn reuse(&mut self, mut previous: Self) {
        // Previous results are colder than anything already used in this engine.
        while let Some(key) = previous.order.pop_back() {
            if !self.entries.contains_key(&key) {
                let entry = previous.entries.remove(&key).unwrap();
                self.bytes += entry.bytes;
                self.entries.insert(key.clone(), entry);
                self.order.push_front(key);
            }
        }
        self.trim();
    }
}

/// FNV-1a over length-prefixed parts. Unlike `DefaultHasher` it gives the same id on 32-bit wasm and 64-bit native,
/// so a project saved in the browser finds its pictures again in the CLI.
pub(super) fn hash_hex(parts: &[&[u8]]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |bytes: &[u8]| {
        for &b in bytes {
            h = (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    for p in parts {
        eat(&(p.len() as u64).to_le_bytes());
        eat(p);
    }
    format!("{h:016x}")
}

impl Engine {
    /// Estimated retained output bytes, not process memory. Shared values are charged per entry.
    pub fn cache_stats(&self) -> serde_json::Value {
        serde_json::json!({
            "entries": self.cache.entries.len(),
            "estimated_bytes": self.cache.entries.iter().map(|(k, v)| outputs_bytes(k, &v.outputs)).sum::<usize>(),
            "budget_bytes": self.cache.budget, "entry_limit": CACHE_LIMIT,
            "hits": self.cache.hits, "misses": self.cache.misses, "evictions": self.cache.evictions,
        })
    }

    /// Offers a previous engine's bounded result cache for reuse when all freshly
    /// registered uploads and font bytes match. Graph keys still check parameters
    /// and inputs. Linked SVG images are excluded as their files are not registered.
    /// Previous entries are colder than current entries and share the same budget.
    pub fn reuse_cache_from(&mut self, previous: Self) {
        if self.uploads == previous.uploads
            && self.fonts == previous.fonts
            && self
                .uploads
                .values()
                .all(|bytes| crate::svg::self_contained(bytes))
        {
            self.cache.reuse(previous.cache);
        }
    }

    pub(super) fn cached_outputs(&mut self, key: &str) -> Option<Rc<Outputs>> {
        self.cache.get(key)
    }

    pub(super) fn cache_outputs(&mut self, key: String, vals: Rc<Outputs>) {
        for (n, _) in vals.iter() {
            self.fresh.push((key.clone(), n.to_string()));
        }
        self.cache.insert(key, vals);
    }

    /// All retained artifacts, including panel-only metadata that is not a graph port.
    pub fn output_names(&self, key: &str) -> Option<Vec<&'static str>> {
        Some(
            self.cache
                .entries
                .get(key)?
                .outputs
                .iter()
                .map(|(name, _)| *name)
                .collect(),
        )
    }

    pub fn value(&self, key: &str, out: &str) -> Option<&Value> {
        self.cache
            .entries
            .get(key)?
            .outputs
            .iter()
            .find(|(n, _)| *n == out)
            .map(|(_, v)| v)
    }

    /// Outputs computed by the last run/step, as `(key, output)`. An earlier output
    /// may have been evicted by a later node; `value` returns `None` in that case.
    pub fn take_fresh(&mut self) -> Vec<(String, String)> {
        std::mem::take(&mut self.fresh)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Mask, Parts, PreparedRun, RgbImage, Solid};
    use super::*;
    use serde_json::json;

    fn solid(bytes: usize) -> Rc<Outputs> {
        Rc::new(vec![(
            "solid",
            Value::Solid(Rc::new(Solid {
                stl: vec![0; bytes],
                stats: json!({}),
            })),
        )])
    }

    #[test]
    fn byte_pressure_promotes_hits_and_replacement_does_not_duplicate_order() {
        let value = solid(1000);
        let charge = outputs_bytes("a", &value);
        let mut cache = OutputCache {
            budget: charge * 2,
            ..Default::default()
        };
        cache.insert("a".into(), value.clone());
        cache.insert("b".into(), value.clone());
        assert!(cache.get("a").is_some());
        cache.insert("c".into(), value.clone());
        assert!(cache.get("b").is_none());
        assert_eq!(cache.evictions, 1);
        assert_eq!(cache.bytes, charge * 2);
        cache.insert("a".into(), value);
        cache.insert("d".into(), solid(1000));
        assert!(cache.entries.contains_key("a"));
        assert!(!cache.entries.contains_key("c"));
        assert_eq!(cache.order.len(), cache.entries.len());
        assert_eq!(cache.bytes, charge * 2);
    }

    #[test]
    fn estimates_charge_buffer_capacity_nested_parts_and_shared_aliases_conservatively() {
        let image = Value::Image(Rc::new(RgbImage {
            w: 1,
            h: 1,
            rgb: Vec::with_capacity(4096),
        }));
        let mask = Value::Mask(Rc::new(Mask {
            w: 1,
            h: 1,
            paint: Vec::with_capacity(2048),
        }));
        let parts = Value::Parts(Rc::new(Parts {
            files: vec![("tile.stl".into(), Vec::with_capacity(8192))],
            meta: json!({"note": "parts"}),
        }));
        assert!(image.estimated_bytes() >= 4096);
        assert!(mask.estimated_bytes() >= 2048);
        assert!(parts.estimated_bytes() >= 8192);
        let outputs = vec![("a", image.clone()), ("b", image)];
        assert!(outputs_bytes("key", &outputs) >= 8192);
    }

    #[test]
    fn metadata_limit_bounds_tiny_entries_and_eviction_is_an_explicit_miss() {
        let mut cache = OutputCache::default();
        for i in 0..=CACHE_LIMIT {
            cache.insert(i.to_string(), solid(0));
        }
        assert_eq!(cache.entries.len(), CACHE_LIMIT);
        assert!(cache.get("0").is_none());
        assert!(cache.get("1").is_some());
        assert_eq!(cache.evictions, 1);
        assert!(cache.bytes < cache.budget);
    }

    fn graph() -> serde_json::Value {
        json!({"nodes":[
            {"id":"a","type":"text","params":{"text":"O","size":20}},
            {"id":"b","type":"morphology","params":{"radius":1}},
            {"id":"c","type":"morphology","params":{"radius":2}},
            {"id":"late","type":"morphology","params":{"radius":3}}
        ],"edges":[
            {"from":["a","mask"],"to":["b","mask"]},
            {"from":["b","mask"],"to":["c","mask"]},
            {"from":["a","mask"],"to":["late","mask"]}
        ]})
    }

    #[test]
    fn oversized_outputs_remain_collectable_and_evicted_ancestors_still_feed_late_consumers() {
        let graph = graph();
        let mut reference = Engine::new();
        let expected = reference.run(&graph, None, &|| 0.0);
        let mut engine = Engine::new();
        engine.cache.budget = 1;
        let mut prepared = PreparedRun::new(&graph, None).unwrap();
        let mut first = String::new();
        for id in ["a", "b", "c", "late"] {
            let r = engine.step(&mut prepared, id, &|| 0.0).unwrap();
            assert_eq!(r["nodes"][id], expected["nodes"][id]);
            assert_eq!(r["fresh"].as_array().unwrap().len(), 1);
            let key = r["nodes"][id]["key"].as_str().unwrap();
            assert_eq!(engine.output_names(key), Some(vec!["mask"]));
            let actual = engine.value(key, "mask").unwrap().encode().unwrap();
            assert_eq!(
                actual,
                reference.value(key, "mask").unwrap().encode().unwrap()
            );
            if id == "a" {
                first = key.to_owned();
            } else {
                assert!(engine.value(&first, "mask").is_none());
                assert!(engine.output_names(&first).is_none());
            }
            assert_eq!(engine.cache.entries.len(), 1);
        }
        drop(prepared);
        let batch = engine.run(&graph, None, &|| 0.0);
        for node in batch["nodes"].as_object().unwrap().values() {
            let available = engine
                .value(node["key"].as_str().unwrap(), "mask")
                .is_some();
            assert_eq!(node["outputs"]["mask"]["available"], available);
        }
        assert_eq!(batch["fresh"].as_array().unwrap().len(), 1);
        assert_eq!(engine.take_fresh().len(), 4);
    }

    #[test]
    fn lazy_tile_artwork_is_recharged_before_the_next_admission() {
        let graph = json!({"nodes":[
            {"id":"text","type":"text","params":{"text":"O","size":20}},
            {"id":"layout","type":"tile_layout","params":{"width_mm":120,"max_x":70,"max_y":70}}
        ],"edges":[{"from":["text","mask"],"to":["layout","mask"]}]});
        let mut engine = Engine::new();
        let result = engine.run(&graph, None, &|| 0.0);
        assert_eq!(result["nodes"]["layout"]["state"], "done", "{result}");
        let key = result["nodes"]["layout"]["key"].as_str().unwrap();
        let before = engine.cache.bytes;
        let Some(Value::Tiles(layout)) = engine.value(key, "tiles") else {
            panic!("{result}")
        };
        assert!(layout.art.get().is_none());
        layout.art.set(vec![vec![[0.0, 0.0]; 10_000]]).unwrap();
        assert!(engine.cache_stats()["estimated_bytes"].as_u64().unwrap() > before as u64);
        engine.cache.budget = before;
        engine.cache.insert("new".into(), solid(1));
        assert!(engine.value(key, "tiles").is_none());
        assert!(engine.value("new", "solid").is_some());
        assert!(engine.cache.bytes <= before);
    }

    #[test]
    fn previous_results_share_one_budget_and_never_displace_current_outputs() {
        let value = solid(1000);
        let charge = outputs_bytes("a", &value);
        let mut previous = Engine::new();
        previous.cache.insert("a".into(), value.clone());
        previous.cache.insert("b".into(), value.clone());
        let mut engine = Engine::new();
        engine.cache.budget = charge * 2;
        engine.cache.insert("c".into(), value);
        engine.reuse_cache_from(previous);
        assert!(engine.value("a", "solid").is_none());
        assert!(engine.value("b", "solid").is_some());
        assert!(engine.value("c", "solid").is_some());
        assert_eq!(engine.cache.bytes, charge * 2);
        assert!(engine.take_fresh().is_empty());
        assert!(engine.cached_outputs("b").is_some());
        assert!(engine.take_fresh().is_empty());
    }
}
