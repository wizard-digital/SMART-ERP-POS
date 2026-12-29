import { type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { useCanFollowLink } from './useCanFollowLink';

interface PermittedLinkProps extends Omit<LinkProps, 'to'> {
  to: string;
  /** Shown instead of the link when the destination is not granted. */
  fallback?: ReactNode;
}

/** A router link that is offered only when the user may open its destination. */
export function PermittedLink({ to, fallback = null, ...rest }: PermittedLinkProps) {
  const canFollow = useCanFollowLink();
  if (!canFollow(to)) return <>{fallback}</>;
  return <Link to={to} {...rest} />;
}
