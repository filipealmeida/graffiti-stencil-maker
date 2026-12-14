//! Sub-step reporting for long nodes. A host (the web worker) installs a hook; nodes call `step` between phases.
//! The hook is per thread, so calls from rayon workers are ignored: report only from the thread running the node.
use std::cell::{Cell, RefCell};
use std::rc::Rc;

type Hook = Rc<dyn Fn(&str, f64)>;

thread_local! {
    static HOOK: RefCell<Option<Hook>> = const { RefCell::new(None) };
}

pub fn set_hook(h: Option<Hook>) {
    HOOK.with(|x| *x.borrow_mut() = h);
}

pub struct Scope {
    previous: Option<Hook>,
}

/// Names a subtask and maps its progress into a range of its parent's progress.
pub fn scope(label: &str, start: f64, end: f64) -> Scope {
    let previous = HOOK.with(|x| x.borrow().clone());
    if let Some(parent) = previous.clone() {
        let label = label.to_string();
        let last = Cell::new(start);
        parent(&label, start);
        set_hook(Some(Rc::new(move |phase, frac| {
            let mapped = (start + (end - start) * frac.clamp(0.0, 1.0)).max(last.get());
            last.set(mapped);
            parent(&format!("{label}: {phase}"), mapped);
        })));
    }
    Scope { previous }
}

impl Drop for Scope {
    fn drop(&mut self) {
        set_hook(self.previous.take());
    }
}

/// A phase just finished: `label` names it, `frac` (0..=1) is how much of the node is now done.
pub fn step(label: &str, frac: f64) {
    let h = HOOK.with(|x| x.borrow().clone());
    if let Some(h) = h {
        h(label, frac.clamp(0.0, 1.0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_sees_steps_until_removed() {
        let seen = Rc::new(RefCell::new(Vec::new()));
        let s = seen.clone();
        set_hook(Some(Rc::new(move |l, f| {
            s.borrow_mut().push((l.to_string(), f))
        })));
        step("a", 0.5);
        step("b", 2.0);
        set_hook(None);
        step("c", 1.0);
        assert_eq!(
            *seen.borrow(),
            vec![("a".to_string(), 0.5), ("b".to_string(), 1.0)]
        );
    }

    #[test]
    fn nested_scopes_map_progress_and_restore_the_parent() {
        let seen = Rc::new(RefCell::new(Vec::new()));
        let s = seen.clone();
        set_hook(Some(Rc::new(move |label, frac| {
            s.borrow_mut().push((label.to_string(), frac))
        })));
        {
            let _tile = scope("tile 2/2", 0.5, 1.0);
            {
                let _phase = scope("planning", 0.2, 0.6);
                step("search", 0.5);
                step("search", 0.25);
            }
            step("verification", 0.9);
        }
        step("done", 1.0);
        set_hook(None);
        let seen = seen.borrow();
        assert_eq!(seen[2].0, "tile 2/2: planning: search");
        assert!((seen[2].1 - 0.7).abs() < 1e-9);
        assert_eq!(seen[2].1, seen[3].1);
        assert_eq!(seen[4].0, "tile 2/2: verification");
        assert_eq!(seen[5], ("done".to_string(), 1.0));
    }
}
