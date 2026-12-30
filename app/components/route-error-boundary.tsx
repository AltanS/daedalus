import { Link, isRouteErrorResponse, useParams, useRouteError } from 'react-router';
import { z } from 'zod';
import { reportError } from '#app/lib/report-error';

const errorDataMessageSchema = z.union([
  z.string().min(1),
  z.object({ message: z.string().min(1) }).transform((d) => d.message),
]);

/**
 * Generic route error boundary component.
 * Use this in individual routes to prevent errors from bubbling up
 * to the layout error boundary during client-side navigation.
 */
export function RouteErrorBoundary() {
  const error = useRouteError();
  const params = useParams();
  const orgSlug = params['orgSlug'];
  const backTo = orgSlug ? `/org/${orgSlug}/playgrounds` : '/dashboard';
  const backLabel = orgSlug ? 'Back to Playgrounds' : 'Back to Dashboard';

  if (isRouteErrorResponse(error)) {
    const parsedMessage = errorDataMessageSchema.safeParse(error.data);
    const detail = parsedMessage.success
      ? parsedMessage.data
      : 'An error occurred while loading this page.';

    return (
      <div className="p-6">
        <h1 className="text-2xl font-bold text-red-600 dark:text-red-400">
          {error.status} {error.statusText}
        </h1>
        <p className="mt-2 text-zinc-600 dark:text-zinc-400">{detail}</p>
        <Link
          to={backTo}
          className="mt-4 inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          &larr; {backLabel}
        </Link>
      </div>
    );
  }

  reportError(error, { boundary: 'route' });

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold text-red-600 dark:text-red-400">
        Something went wrong
      </h1>
      <p className="mt-2 text-zinc-600 dark:text-zinc-400">
        An unexpected error occurred while loading this page.
      </p>
      {import.meta.env.DEV && error instanceof Error && (
        <pre className="mt-4 overflow-auto rounded bg-zinc-100 p-4 text-sm dark:bg-zinc-800">
          {error.message}
        </pre>
      )}
      <Link
        to={backTo}
        className="mt-4 inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
      >
        &larr; {backLabel}
      </Link>
    </div>
  );
}
