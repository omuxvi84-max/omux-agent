import ghost from '../assets/ghost.png';

/** App mark: the ghost character, cropped, no background. */
export default function Logo({ size = 40 }: { size?: number }) {
  return <img className="logo-mark" src={ghost} alt="" width={size} height={size} draggable={false} />;
}
