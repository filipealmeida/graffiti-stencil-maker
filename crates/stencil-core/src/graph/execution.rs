//! Dependency-ordered evaluation and bounded output caching.

use super::{
    cache::hash_hex,
    catalogue::catalogue,
    migrate::migrate,
    params::clean_params,
    types::{NodeDef, Outputs},
    validation::plan,
    Engine,
};
use serde_json::{json, Map, Value as Json};
use std::{collections::HashMap, rc::Rc};

/// One validated, migrated run. Retains evaluated inputs even if the bounded engine cache evicts them.
/// Drop it to abandon a run; outputs already computed remain in the engine's normal cache.
pub struct PreparedRun {
    graph: Json,
    defs: HashMap<&'static str, NodeDef>,
    order: Vec<String>,
    feeds: HashMap<(String, String), (String, String)>,
    by_id: HashMap<String, usize>,
    results: HashMap<String, Option<(String, Rc<Outputs>)>>,
}

impl PreparedRun {
    pub fn new(graph: &Json, targets: Option<&[String]>) -> Result<Self, String> {
        let graph = migrate(graph);
        let defs: HashMap<_, _> = catalogue().into_iter().map(|d| (d.id, d)).collect();
        let order = plan(&graph, &defs, targets)?;
        let needed: std::collections::HashSet<_> = order.iter().map(String::as_str).collect();
        let feeds = graph["edges"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| {
                let s = |v: &Json, i: usize| v.get(i).and_then(Json::as_str).map(str::to_string);
                Some((
                    (s(&e["to"], 0)?, s(&e["to"], 1)?),
                    (s(&e["from"], 0)?, s(&e["from"], 1)?),
                ))
            })
            .collect();
        let by_id = graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .filter(|(_, n)| needed.contains(n["id"].as_str().unwrap()))
            .map(|(i, n)| (n["id"].as_str().unwrap().to_string(), i))
            .collect();
        Ok(Self {
            graph,
            defs,
            order,
            feeds,
            by_id,
            results: HashMap::new(),
        })
    }

    pub fn order(&self) -> &[String] {
        &self.order
    }

    /// Scheduling metadata includes migrated nodes and only the selected targets' dependency closure.
    pub fn schedule(&self) -> Json {
        let needed: std::collections::HashSet<_> = self.order.iter().map(String::as_str).collect();
        let nodes: Vec<_> = self.graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| needed.contains(n["id"].as_str().unwrap()))
            .map(|n| json!({"id": n["id"], "type": n["type"]}))
            .collect();
        let edges: Vec<_> = self.graph["edges"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| needed.contains(e["to"][0].as_str().unwrap()))
            .collect();
        json!({"nodes": nodes, "edges": edges})
    }
}

impl Engine {
    /// Evaluates the graph, or only the ancestors of `targets`. `now` returns epoch milliseconds.
    pub fn run(&mut self, graph: &Json, targets: Option<&[String]>, now: &dyn Fn() -> f64) -> Json {
        self.fresh.clear();
        let mut prepared = match PreparedRun::new(graph, targets) {
            Ok(p) => p,
            Err(e) => {
                return json!({"status": "error", "error": e, "nodes": {}, "log": [], "fresh": []})
            }
        };
        let mut nodes_json = Map::new();
        for n in prepared.graph["nodes"].as_array().into_iter().flatten() {
            nodes_json.insert(
                n["id"].as_str().unwrap_or("").to_string(),
                json!({"state": "pending"}),
            );
        }
        let t0 = now();
        let mut log = Vec::new();
        let order = prepared.order.clone();
        self.evaluate(&mut prepared, &order, now, t0, &mut nodes_json, &mut log);
        self.run_result(nodes_json, log)
    }

    /// Evaluates exactly one selected node. Parents must already have been stepped, in any topological order.
    pub fn step(
        &mut self,
        prepared: &mut PreparedRun,
        id: &str,
        now: &dyn Fn() -> f64,
    ) -> Result<Json, String> {
        if !prepared.by_id.contains_key(id) {
            return Err(format!("node '{id}' is not selected for this run"));
        }
        if prepared.results.contains_key(id) {
            return Err(format!("node '{id}' was already evaluated"));
        }
        let node = &prepared.graph["nodes"][prepared.by_id[id]];
        let def = &prepared.defs[node["type"].as_str().unwrap()];
        for (port, _, _) in &def.inputs {
            if let Some((src, _)) = prepared.feeds.get(&(id.to_string(), port.to_string())) {
                if !prepared.results.contains_key(src) {
                    return Err(format!("node '{id}' is waiting for '{src}'"));
                }
            }
        }
        self.fresh.clear();
        let mut nodes = Map::new();
        let mut log = Vec::new();
        self.evaluate(
            prepared,
            &[id.to_string()],
            now,
            now(),
            &mut nodes,
            &mut log,
        );
        Ok(self.run_result(nodes, log))
    }

    fn evaluate(
        &mut self,
        prepared: &mut PreparedRun,
        order: &[String],
        now: &dyn Fn() -> f64,
        t0: f64,
        nodes_json: &mut Map<String, Json>,
        log: &mut Vec<Json>,
    ) {
        let PreparedRun {
            graph,
            defs,
            feeds,
            by_id,
            results,
            ..
        } = prepared;
        let mut say = |level: &str, node: &str, ty: &str, msg: String, ms: Option<f64>| {
            log.push(json!({"at": now(), "t": ((now() - t0) / 10.0).round() / 100.0, "level": level, "node": node, "type": ty, "msg": msg, "ms": ms}));
        };
        for id in order {
            let node = &graph["nodes"][by_id[id]];
            let ty = node["type"].as_str().unwrap_or("");
            let def = &defs[ty];
            let params = clean_params(def, node.get("params"));
            let fail = |nodes: &mut Map<String, Json>,
                        results: &mut HashMap<String, Option<(String, Rc<Outputs>)>>,
                        msg: String| {
                nodes.insert(id.clone(), json!({"state": "error", "error": msg}));
                results.insert(id.clone(), None);
            };

            let mut inputs = HashMap::new();
            let mut keys = Vec::new();
            let mut problem = None;
            for (port, _, required) in &def.inputs {
                match feeds.get(&(id.clone(), port.to_string())) {
                    None if *required => {
                        problem = Some(format!("input '{port}' is not connected"));
                        break;
                    }
                    None => {}
                    Some((src, out)) => match results.get(src) {
                        Some(Some((key, vals))) => match vals.iter().find(|(n, _)| n == out) {
                            Some((_, v)) => {
                                inputs.insert(port.to_string(), v.clone());
                                keys.push(format!("{key}:{out}"));
                            }
                            None => {
                                problem = Some(format!("'{out}' is not available from {src}"));
                                break;
                            }
                        },
                        _ => {
                            problem =
                                Some("an earlier node failed: fix that one first".to_string());
                            break;
                        }
                    },
                }
            }
            if let Some(m) = problem {
                say("error", &id, ty, m.clone(), None);
                fail(nodes_json, results, m);
                continue;
            }
            if matches!(
                ty,
                "bridges"
                    | "transform_3d"
                    | "remesh"
                    | "pads"
                    | "ring"
                    | "fragments"
                    | "tiles"
                    | "export"
                    | "roll_up_seams"
            ) && inputs.values().any(|v| {
                let meta = match v {
                    super::Value::Solid(s) => &s.stats,
                    super::Value::Parts(p) => &p.meta,
                    _ => return false,
                };
                !meta["roll_up"].is_null() || !meta["hinge"].is_null()
            }) {
                let m = "geometry-changing nodes cannot follow experimental hinges: transform, bridge, split, simplify and add hardware before hinging".to_string();
                say("error", &id, ty, m.clone(), None);
                fail(nodes_json, results, m);
                continue;
            }

            let pj = Json::Object(params.0.clone()).to_string();
            let key = hash_hex(&[ty.as_bytes(), pj.as_bytes(), keys.join("|").as_bytes()]);
            let cached = self.cached_outputs(&key);
            let t1 = now();
            let vals = match cached {
                Some(v) => Ok((v, true)),
                None => (def.run)(self, &inputs, &params).map(|v| (Rc::new(v), false)),
            };
            match vals {
                Err(msg) => {
                    say("error", &id, ty, msg.clone(), None);
                    fail(nodes_json, results, msg);
                }
                Ok((vals, was_cached)) => {
                    let ms = (now() - t1).round();
                    if !was_cached {
                        self.cache_outputs(key.clone(), vals.clone());
                    }
                    say(
                        "info",
                        &id,
                        ty,
                        if was_cached {
                            "cached".into()
                        } else {
                            "done".into()
                        },
                        if was_cached { None } else { Some(ms) },
                    );
                    let outputs: Map<String, Json> = def
                        .outputs
                        .iter()
                        .map(|(n, t)| {
                            (
                                n.to_string(),
                                json!({"type": t, "available": vals.iter().any(|(k, _)| k == n)}),
                            )
                        })
                        .collect();
                    nodes_json.insert(id.clone(), json!({"state": "done", "key": key, "cached": was_cached, "ms": ms, "outputs": outputs}));
                    results.insert(id.clone(), Some((key, vals)));
                }
            }
        }
    }

    fn run_result(&self, mut nodes: Map<String, Json>, log: Vec<Json>) -> Json {
        for node in nodes.values_mut() {
            if let Some(key) = node["key"].as_str().map(str::to_owned) {
                if let Some(outputs) = node["outputs"].as_object_mut() {
                    for (out, state) in outputs {
                        state["available"] = json!(self.value(&key, out).is_some());
                    }
                }
            }
        }
        let fresh: Vec<Json> = self
            .fresh
            .iter()
            .filter_map(|(k, o)| {
                self.value(k, o)
                    .map(|v| json!({"key": k, "out": o, "kind": v.kind()}))
            })
            .collect();
        json!({"status": "done", "nodes": nodes, "log": log, "fresh": fresh})
    }
}
