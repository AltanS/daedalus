import type { MetaFunction } from 'react-router';
import { Link } from 'react-router';
import PublicWrapper from '#app/components/public-wrapper';
import { useOptionalUser } from '#app/hooks/use-user';

export const meta: MetaFunction = () => [
  { title: 'Daedalus — Playground & Live-Preview Hub' },
  {
    name: 'description',
    content: 'Central playground store, live web server proxy, and MCP review hub for your fleet.',
  },
];

export default function Index() {
  const user = useOptionalUser();

  return (
    <PublicWrapper>
      <h1 className="mb-4 text-3xl font-bold">Daedalus</h1>
      <p className="mb-8 text-muted-foreground">
        {user
          ? `Welcome back, ${user.name}. Open your organization playgrounds to review agent artifacts and live servers.`
          : 'Central playground store, live preview proxy, and MCP feedback hub for your agent fleet.'}
      </p>
      <div className="flex gap-4">
        {user ? (
          <Link
            to="/dashboard"
            className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-primary-foreground hover:bg-primary/90"
          >
            Open Organizations
          </Link>
        ) : (
          <Link
            to="/login"
            className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-primary-foreground hover:bg-primary/90"
          >
            Sign In
          </Link>
        )}
      </div>
    </PublicWrapper>
  );
}
