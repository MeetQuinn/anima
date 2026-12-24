import { initialOf } from '@/lib/avatars';
import { cn } from '@/lib/utils';

const sizes = {
  20: 'size-5 rounded-sm type-meta',
  24: 'size-6 rounded-sm type-meta',
  28: 'size-7 rounded-md type-ui',
  32: 'size-8 rounded-md type-ui',
  36: 'size-9 rounded-md type-body',
  /** The top of an agent's page: 80px on a phone. */
  96: 'size-20 rounded-lg type-page md:size-24',
};

/**
 * An agent's or a person's picture, or their initial on a ground of its own. It is
 * decoration: the name is always written beside it.
 */
export function Avatar({
  src,
  name,
  color,
  size = 32,
  ground = 'paper',
  dim = false,
  className,
}: {
  src?: string;
  name: string;
  /** An agent's own colour (`agentColor`), under its initial. People have none. */
  color?: string;
  size?: keyof typeof sizes;
  /** `spine` on the dark sidebar. */
  ground?: 'paper' | 'spine';
  /** It can't be reached. */
  dim?: boolean;
  className?: string;
}) {
  const look = cn(
    'shrink-0 ring-1',
    sizes[size],
    ground === 'spine' ? 'ring-avatar-ring-spine' : 'ring-text/10',
    dim && 'opacity-40 grayscale',
    className,
  );
  if (src) return <img src={src} alt="" loading="lazy" className={cn(look, 'object-cover')} />;
  return (
    <span
      aria-hidden="true"
      style={color ? { background: color } : undefined}
      className={cn(
        look,
        'inline-flex items-center justify-center font-semibold',
        color ? 'text-white' : 'bg-surface-sunken text-text-muted',
      )}
    >
      {initialOf(name)}
    </span>
  );
}
