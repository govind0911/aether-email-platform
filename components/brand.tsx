/** Aether logo. The images are cut from the supplied brand file (see public/brand). */
type Variant = "compact" | "full" | "mark";

const FILES: Record<Variant, { light: string; dark: string; ratio: number }> = {
  compact: { light: "/brand/logo-compact-light.png", dark: "/brand/logo-compact-dark.png", ratio: 654 / 204 },
  full: { light: "/brand/logo-light.png", dark: "/brand/logo-dark.png", ratio: 712 / 204 },
  mark: { light: "/brand/mark-light.png", dark: "/brand/mark-dark.png", ratio: 242 / 204 },
};

/** `height` is in pixels; width follows the image's aspect ratio. Use tone="dark" on the brand-blue background. */
export function Logo({ variant = "compact", tone = "light", height = 32, className = "" }: { variant?: Variant; tone?: "light" | "dark"; height?: number; className?: string }) {
  const f = FILES[variant];
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={tone === "dark" ? f.dark : f.light} alt="Aether" height={height} width={Math.round(height * f.ratio)} style={{ height, width: "auto" }} className={className} draggable={false} />;
}
