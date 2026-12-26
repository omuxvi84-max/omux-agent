import Orb, { type OrbState } from './Orb';
import type { LiveState } from '../lib/live';

export type MascotState = LiveState | 'idle' | 'thinking';

type Props = {
  size?: number;
  state?: MascotState;
  energy?: () => number;
  interactive?: boolean;
  label?: string;
  onPress?: () => void;
};

/** Muxi's companion: the gradient orb, alive on every gate and at home. */
export default function Mascot({ size = 180, state = 'idle', energy, interactive, label, onPress }: Props) {
  const orbState: OrbState = state === 'thinking' ? 'idle' : state;
  const figure = <Orb size={size} state={orbState} energy={energy} />;
  if (!onPress && !interactive) return figure;
  return (
    <button type="button" className="mascot-hit" aria-label={label ?? 'Talk to Muxi'} onClick={onPress}>
      {figure}
    </button>
  );
}
