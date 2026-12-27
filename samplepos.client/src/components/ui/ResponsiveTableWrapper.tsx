import type { ReactNode } from 'react';

interface ResponsiveTableWrapperProps {
    children: ReactNode;
    className?: string;
}

export function ResponsiveTableWrapper({ children, className }: ResponsiveTableWrapperProps) {
    return <div className={className ?? 'overflow-x-auto w-full'}>{children}</div>;
}
