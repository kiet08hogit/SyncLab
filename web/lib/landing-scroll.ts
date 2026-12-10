/** Scroll the landing page to a section without adding a history entry. */
export function scrollLandingTo(top: number, smooth = true) {
  window.scrollTo({ top, behavior: smooth ? "smooth" : "instant" });
}
