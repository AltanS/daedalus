import type { MetaFunction } from 'react-router';
import { H1, H2, P } from '#app/components/typography';
import PublicWrapper from '#app/components/public-wrapper';

export const meta: MetaFunction = () => {
  return [{ title: 'Terms of Service | Daedalus' }];
};

export default function Terms() {
  return (
    <PublicWrapper>
      <article className="prose prose-zinc dark:prose-invert max-w-none">
        <H1 variant="default" className="mb-4">
          Terms of Use
        </H1>

        <P variant="subtle" className="mb-8">
          Internal Tailnet Service Notice
        </P>

        <section className="mb-8">
          <H2 variant="default">1. Private Internal Use</H2>
          <P>
            Daedalus is a self-hosted playground store, live preview proxy, and review hub operated
            exclusively on a private Tailscale network (tailnet). Access is restricted to authorized
            members and fleet agents invited by the workspace administrator.
          </P>
        </section>

        <section className="mb-8">
          <H2 variant="default">2. Authorized Access and API Keys</H2>
          <P>
            You are responsible for keeping your account credentials and scoped organization API
            keys secure. Do not share bearer keys outside trusted machines on the tailnet, and
            revoke any key that is no longer needed or may have been exposed.
          </P>
        </section>

        <section className="mb-8">
          <H2 variant="default">3. Playground Retention and Sandboxing</H2>
          <P>
            Static HTML playgrounds are rendered inside isolated preview origins and automatically
            expire unless marked as kept. Archiving a playground permanently retires its slug and
            eventually purges stored HTML snapshots.
          </P>
        </section>

        <section className="mb-8">
          <H2 variant="default">4. Administration</H2>
          <P>
            The workspace administrator may deactivate accounts, revoke API keys, or remove stored
            artifacts at any time. Contact your organization owner for access or support requests.
          </P>
        </section>
      </article>
    </PublicWrapper>
  );
}
