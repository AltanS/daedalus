import { Toaster as Sonner } from 'sonner';
import { SirenIcon, CheckIcon, AlertTriangleIcon } from 'lucide-react';

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ theme, ...props }: ToasterProps) => {
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        error: <SirenIcon className="text-red-500 w-5 h-5" />,
        success: <CheckIcon className="text-emerald-500 w-5 h-5" />,
        warning: <AlertTriangleIcon className="text-amber-500 w-5 h-5" />,
      }}
      toastOptions={{
        classNames: {
          toast:
            'group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg',
          description: 'group-[.toast]:text-muted-foreground',
          error: 'border border-red-500/30 dark:border-red-500/40',
          success: 'border border-emerald-500/30 dark:border-emerald-500/40',
          warning: 'border border-amber-500/30 dark:border-amber-500/40',
          actionButton: 'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
          cancelButton: 'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
          closeButton:
            'group-[.toast]:bg-background group-[.toast]:text-muted-foreground group-[.toast]:border-border hover:group-[.toast]:text-foreground',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
