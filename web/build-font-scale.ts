/**
 * Text size setting: a PostCSS step that multiplies every fixed font size and
 * line height in the app's CSS by `var(--app-font-scale, 1)`.
 *
 * Tailwind's text tokens (`--text-xs: 0.75rem`), arbitrary sizes
 * (`text-[11px]`), spacing-based line heights (`leading-5`) and the plain CSS
 * files all scale, while spacing, borders and icons keep their size. Relative
 * values (`em`, `%`, unitless line heights) follow on their own. CSS from
 * packages (xterm and the like) is left alone.
 */

const SCALE = "var(--app-font-scale, 1)";
const LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:px|rem)$/;
const FONT_SHORTHAND_SIZE =
  /(^|\s)(-?(?:\d+\.?\d*|\.\d+)(?:px|rem))(?:\/(-?(?:\d+\.?\d*|\.\d+)(?:px|rem)))?(?=\s)/;

function scaled(value: string): string {
  return `calc(${value} * ${SCALE})`;
}

/** Tailwind font size tokens, not their `--line-height` companions. */
function isTextSizeToken(prop: string): boolean {
  return (
    prop.startsWith("--text-") &&
    !prop.startsWith("--text-shadow") &&
    !prop.slice("--text-".length).includes("--")
  );
}

/**
 * The scaled value of one declaration, or null to leave it unchanged.
 */
export function scaleFontDeclaration(
  prop: string,
  value: string,
): string | null {
  const trimmed = value.trim();
  if (trimmed.includes("--app-font-scale")) {
    return null;
  }
  if (prop === "font-size" || isTextSizeToken(prop)) {
    return LENGTH.test(trimmed) ? scaled(trimmed) : null;
  }
  if (prop === "line-height" || prop === "--tw-leading") {
    if (LENGTH.test(trimmed) || trimmed.includes("var(--spacing")) {
      return scaled(trimmed);
    }
    return null;
  }
  if (prop === "font") {
    const match = FONT_SHORTHAND_SIZE.exec(trimmed);
    if (!match) {
      return null;
    }
    const [whole, lead, size, lineHeight] = match;
    const replacement = `${lead}${scaled(size!)}${
      lineHeight ? ` / ${scaled(lineHeight)}` : ""
    }`;
    return (
      trimmed.slice(0, match.index) +
      replacement +
      trimmed.slice(match.index + whole.length)
    );
  }
  return null;
}

interface ScalableDeclaration {
  prop: string;
  value: string;
  source?: { input?: { file?: string } };
}

export function fontScalePostcssPlugin() {
  return {
    postcssPlugin: "codex-deck-font-scale",
    Declaration(declaration: ScalableDeclaration) {
      const file = declaration.source?.input?.file ?? "";
      if (/[\\/]node_modules[\\/]/.test(file)) {
        return;
      }
      const next = scaleFontDeclaration(declaration.prop, declaration.value);
      if (next !== null) {
        declaration.value = next;
      }
    },
  };
}
