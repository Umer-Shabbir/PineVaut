import './Skeleton.css';

interface SkeletonBlockProps {
  width?: string;
  height?: string;
  radius?: string;
  className?: string;
}

export function SkeletonBlock({ width = '100%', height = '12px', radius = '4px', className }: SkeletonBlockProps) {
  return (
    <span
      className={['pv-skeleton', className ?? ''].filter(Boolean).join(' ')}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}
