import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

/**
 * Finds the matching closing brace index for an opening `{` at `openIdx`,
 * respecting quoted strings and CSS comments.
 */
function findMatchingBrace(css: string, openIdx: number): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIdx; i < css.length; i++) {
    const ch = css[i];
    const next = css[i + 1];
    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) return css.length - 1;
      i = end + 1;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return css.length - 1;
}

/**
 * Removes or unwraps at-rule blocks matching `startRegex`.
 * When `mode === 'remove'`, the entire block is deleted.
 * When `mode === 'unwrap'`, the wrapper header & braces are removed while inner CSS stays in place.
 */
function processAtRuleBlocks(css: string, startRegex: RegExp, mode: 'remove' | 'unwrap'): string {
  let result = css;
  let guard = 0;
  while (guard++ < 500) {
    startRegex.lastIndex = 0;
    const match = startRegex.exec(result);
    if (!match) break;
    const startIdx = match.index;
    const openBraceIdx = result.indexOf('{', startIdx);
    const semicolonIdx = result.indexOf(';', startIdx);
    // Statement form (e.g. `@layer components;`)
    if (semicolonIdx !== -1 && (openBraceIdx === -1 || semicolonIdx < openBraceIdx)) {
      result = result.slice(0, startIdx) + result.slice(semicolonIdx + 1);
      continue;
    }
    if (openBraceIdx === -1) break;
    const closeBraceIdx = findMatchingBrace(result, openBraceIdx);
    const inner = result.slice(openBraceIdx + 1, closeBraceIdx);
    result =
      result.slice(0, startIdx) +
      (mode === 'unwrap' ? inner : '') +
      result.slice(closeBraceIdx + 1);
  }
  return result;
}

/**
 * Unwraps `:where(...)` pseudo-classes (Chrome 88+ only) into plain selectors
 * so Tailwind utilities like `space-y-*`, `space-x-*`, and `divide-y` work on Android 8.0 (Chrome 58+).
 */
function unwrapWherePseudo(css: string): string {
  let result = css;
  let guard = 0;
  while (guard++ < 500) {
    const idx = result.indexOf(':where(');
    if (idx === -1) break;
    let depth = 0;
    let endIdx = -1;
    for (let i = idx + 6; i < result.length; i++) {
      if (result[i] === '(') depth++;
      else if (result[i] === ')') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    if (endIdx === -1) break;
    const inner = result.slice(idx + 7, endIdx);
    result = result.slice(0, idx) + inner + result.slice(endIdx + 1);
  }
  return result;
}

/**
 * Converts 4-digit (#rgba) and 8-digit (#rrggbbaa) hex colors (Chrome 62+)
 * into classic rgba(r, g, b, a) (Chrome 1+) for stock Android 8.0 WebView compatibility.
 */
function convertAlphaHexToRgba(css: string): string {
  return css.replace(
    /(^|[\s:,(])#([0-9a-fA-F]{8}|[0-9a-fA-F]{4})(?=[\s;),}])/g,
    (_full, prefix: string, hex: string) => {
      let r: number;
      let g: number;
      let b: number;
      let a: number;
      if (hex.length === 8) {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
        a = parseInt(hex.slice(6, 8), 16) / 255;
      } else {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
        a = parseInt(hex[3] + hex[3], 16) / 255;
      }
      const alphaStr = Number(a.toFixed(3)).toString();
      return `${prefix}rgba(${r},${g},${b},${alphaStr})`;
    }
  );
}

/**
 * Downgrades Tailwind CSS v4 bundle output so it renders pixel-identically
 * inside stock Android 8.0 (API 26) System WebView (Chromium 58-74),
 * which does not support @layer, @property, color-mix(), oklch/oklab,
 * :where(), logical properties, or individual translate/scale/rotate properties.
 */
function transformCssForAndroid8(rawCss: string): string {
  let css = rawCss;

  // 1. Remove @property rules (Chrome 85+ only; Tailwind already provides a *,::before,::after fallback)
  css = processAtRuleBlocks(css, /@property\s+[^{]+\{/g, 'remove');

  // 2. Remove @supports (...color-mix...) progressive blocks (keep the fallback rules right before them)
  css = processAtRuleBlocks(css, /@supports\s*\([^{]*color-mix[^{]*\{/g, 'remove');

  // 3. Unwrap @layer blocks in exact source order (properties -> theme -> base -> components -> utilities)
  css = processAtRuleBlocks(css, /@layer\b[^{;]*[;{]/g, 'unwrap');

  // 4. Unwrap Tailwind's --tw-* fallback @supports wrapper so custom properties always initialize on Chrome 58+
  css = processAtRuleBlocks(
    css,
    /@supports\s*\(\(\(-webkit-hyphens:\s*none\)\)[^{]*\{/g,
    'unwrap'
  );

  // 5. Strip CSS Color 4 gradient interpolation spaces (Chrome 111+ only)
  css = css.replace(/\s+in\s+(?:oklab|oklch|srgb|hsl|lab|lch)\b/g, '');

  // 6. Convert 4-digit & 8-digit hex colors to classic rgba() (Chrome 1+)
  css = convertAlphaHexToRgba(css);

  // 7. Expand ALL CSS Logical Properties (Chrome 87+ only) to physical properties (Chrome 1+)
  css = css.replace(/([;{\s])inset-inline-start\s*:\s*([^;{}]+)/g, '$1left:$2');
  css = css.replace(/([;{\s])inset-inline-end\s*:\s*([^;{}]+)/g, '$1right:$2');
  css = css.replace(/([;{\s])inset-block-start\s*:\s*([^;{}]+)/g, '$1top:$2');
  css = css.replace(/([;{\s])inset-block-end\s*:\s*([^;{}]+)/g, '$1bottom:$2');
  css = css.replace(/([;{\s])inset-inline\s*:\s*([^;{}]+)/g, '$1left:$2;right:$2');
  css = css.replace(/([;{\s])inset-block\s*:\s*([^;{}]+)/g, '$1top:$2;bottom:$2');
  css = css.replace(/([;{\s])inset\s*:\s*([^;{}]+)/g, '$1top:$2;right:$2;bottom:$2;left:$2');

  css = css.replace(/([;{\s])padding-inline-start\s*:\s*([^;{}]+)/g, '$1padding-left:$2');
  css = css.replace(/([;{\s])padding-inline-end\s*:\s*([^;{}]+)/g, '$1padding-right:$2');
  css = css.replace(/([;{\s])padding-block-start\s*:\s*([^;{}]+)/g, '$1padding-top:$2');
  css = css.replace(/([;{\s])padding-block-end\s*:\s*([^;{}]+)/g, '$1padding-bottom:$2');
  css = css.replace(/([;{\s])padding-inline\s*:\s*([^;{}]+)/g, '$1padding-left:$2;padding-right:$2');
  css = css.replace(/([;{\s])padding-block\s*:\s*([^;{}]+)/g, '$1padding-top:$2;padding-bottom:$2');

  css = css.replace(/([;{\s])margin-inline-start\s*:\s*([^;{}]+)/g, '$1margin-left:$2');
  css = css.replace(/([;{\s])margin-inline-end\s*:\s*([^;{}]+)/g, '$1margin-right:$2');
  css = css.replace(/([;{\s])margin-block-start\s*:\s*([^;{}]+)/g, '$1margin-top:$2');
  css = css.replace(/([;{\s])margin-block-end\s*:\s*([^;{}]+)/g, '$1margin-bottom:$2');
  css = css.replace(/([;{\s])margin-inline\s*:\s*([^;{}]+)/g, '$1margin-left:$2;margin-right:$2');
  css = css.replace(/([;{\s])margin-block\s*:\s*([^;{}]+)/g, '$1margin-top:$2;margin-bottom:$2');

  css = css.replace(/([;{\s])border-inline-start/g, '$1border-left');
  css = css.replace(/([;{\s])border-inline-end/g, '$1border-right');
  css = css.replace(/([;{\s])border-block-start/g, '$1border-top');
  css = css.replace(/([;{\s])border-block-end/g, '$1border-bottom');

  // 8. Convert CSS Transforms Level 2 individual properties (Chrome 104+ only) to classic `transform:`
  // Tailwind v4 emits percentage scale values (`--tw-scale-x: 110%`) which are invalid in transform:scale()
  css = css.replace(/(--tw-scale-[xyz]\s*:\s*)(\d+(?:\.\d+)?)%/g, (_m, prop: string, pct: string) => {
    return `${prop}${Number((parseFloat(pct) / 100).toFixed(4))}`;
  });
  css = css.replace(
    /([;{\s])translate\s*:\s*var\(--tw-translate-x\)\s+var\(--tw-translate-y\)/g,
    '$1transform:translate(var(--tw-translate-x,0),var(--tw-translate-y,0))'
  );
  css = css.replace(
    /([;{\s])scale\s*:\s*var\(--tw-scale-x\)\s+var\(--tw-scale-y\)/g,
    '$1transform:scale(var(--tw-scale-x,1),var(--tw-scale-y,1))'
  );
  css = css.replace(
    /([;{\s])scale\s*:\s*(-?\d*\.?\d+)\s*(?=[;}])/g,
    '$1transform:scale($2)'
  );
  css = css.replace(
    /([;{\s])rotate\s*:\s*(-?\d*\.?\d+(?:deg|rad|turn|grad))\s*(?=[;}])/g,
    '$1transform:rotate($2)'
  );

  // 9. Add grid-gap alias before gap for Chrome 57-65 CSS Grid
  css = css.replace(/([;{\s])gap\s*:\s*([^;{}]+)/g, '$1grid-gap:$2;gap:$2');

  // 10. Unwrap :where(...) selectors (Chrome 88+ only)
  css = unwrapWherePseudo(css);

  return css;
}

function android8CompatCssPlugin(): Plugin {
  return {
    name: 'android8-compat-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'asset' && item.fileName.endsWith('.css') && typeof item.source === 'string') {
          item.source = transformCssForAndroid8(item.source);
        }
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      android8CompatCssPlugin(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      // Transpile JS and CSS for broad Android 8.0 (API 26) System WebView compatibility
      target: ['es2018', 'chrome61'],
      cssTarget: 'chrome61',
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
