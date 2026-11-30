import { THEME_STORAGE_KEY } from "./theme-constants";

/**
 * Blocking inline script that applies the saved theme while the HTML is
 * still being parsed, so there is no light/dark flash before hydration.
 * Rendered once in <head> by the root layout. It mirrors `applyTheme()`.
 *
 * The content is a build-time constant with no user input, so the
 * `dangerouslySetInnerHTML` here is not an injection vector.
 */
const script = `(function(){try{var p=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});var d=p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light"}catch(e){}})()`;

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
