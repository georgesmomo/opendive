//! Backend seam: one implementation per windowing system.

use crate::imaging::RawImage;
use crate::{DisplayInfo, Exclusion, Rect, Result, WindowInfo};

pub(crate) trait Backend: Send + Sync {
    fn name(&self) -> &'static str;
    /// Displays, primary first, `index` = position in this list.
    fn displays(&self) -> Result<Vec<DisplayInfo>>;
    /// Focused window (skipping excluded ones where possible).
    fn active_window(&self, ex: &Exclusion) -> Result<Option<WindowInfo>>;
    /// BGRA pixels of `rect` (virtual desktop, physical px). Areas outside every display are black.
    fn grab(&self, rect: Rect) -> Result<RawImage>;
    /// New exclusion list (backends that can exclude windows natively apply it here).
    fn set_exclusion(&self, _ex: &Exclusion) {}
    /// Native capture of one window (unoccluded) if the backend can do it; `None` = crop the screen.
    fn grab_window(&self, _w: &WindowInfo) -> Option<Result<RawImage>> {
        None
    }
}

/// Primary first, then left-to-right / top-to-bottom; re-index.
pub(crate) fn normalize_displays(d: &mut [DisplayInfo]) {
    d.sort_by_key(|x| (!x.primary, x.bounds.x, x.bounds.y));
    if !d.iter().any(|x| x.primary) {
        if let Some(first) = d.first_mut() {
            first.primary = true;
        }
    }
    for (i, x) in d.iter_mut().enumerate() {
        x.index = i as u32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalize_puts_primary_first() {
        let mk = |x, p| DisplayInfo {
            index: 9,
            name: String::new(),
            bounds: Rect::new(x, 0, 10, 10),
            scale_factor: 1.0,
            primary: p,
        };
        let mut v = vec![mk(-10, false), mk(20, false), mk(0, true)];
        normalize_displays(&mut v);
        assert_eq!(
            v.iter().map(|d| (d.index, d.bounds.x)).collect::<Vec<_>>(),
            vec![(0, 0), (1, -10), (2, 20)]
        );
        let mut v = vec![mk(5, false), mk(-5, false)];
        normalize_displays(&mut v);
        assert!(v[0].primary && v[0].bounds.x == -5);
    }
}
