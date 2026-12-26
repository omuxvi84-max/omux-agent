import ghost from '../assets/ghost.jpg';

/** App mark: a cropped view of Muxi's ghost, used at small sizes in headers. */
export default function Logo({ size = 40 }: { size?: number }) {
  return (
    <img
      src={ghost}
      alt=""
      width={size}
      height={size}
      draggable={false}
      className="logo-mark"
      style={{ width: size, height: size }}
    />
  );
}
