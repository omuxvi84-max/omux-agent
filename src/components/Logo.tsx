/** App mark: a tiny gradient orb, matching the living companion. */
export default function Logo({ size = 40 }: { size?: number }) {
  return <span className="logo-mark" style={{ width: size, height: size }} aria-hidden="true" />;
}
