import type { MetaFunction } from 'react-router';
import { H1, H2, P } from '#app/components/typography';
import PublicWrapper from '#app/components/public-wrapper';

export const meta: MetaFunction = () => {
  return [{ title: 'Privacy Notice | Daedalus' }];
};

export default function Privacy() {
  return (
    <PublicWrapper>
      <article className="prose prose-zinc dark:prose-invert max-w-none">
        <H1 variant="default" className="mb-4">
          Privacy Notice
        </H1>

        <P variant="subtle" className="mb-8">
          Internal Tailnet Service Notice
        </P>

        <section className="mb-8">
          <H2 variant="default">1. Data Stored by Daedalus</H2>
          <P>
            This self-hosted Daedalus instance stores only the data required to run the service on
            your private tailnet:
          </P>
          <ul className="mt-4">
            <li>Account records (name, email address, password hash, and organization roles)</li>
            <li>Hashed API key credentials, key prefixes, and last-used timestamps</li>
            <li>Published playground HTML snapshots, live proxy metadata, reviews, and comments</li>
          </ul>
        </section>

        <section className="mb-8">
          <H2 variant="default">2. Session Cookies</H2>
          <P>
            Daedalus sets HTTP-only session cookies solely for sign-in state and one-time flash
            notifications. No third-party advertising trackers or analytics scripts are loaded.
          </P>
        </section>

        <section className="mb-8">
          <H2 variant="default">3. Retention and Deletion</H2>
          <P>
            Unpinned playgrounds archive automatically after their configured expiry window, and
            archived revision HTML is purged after the retention period. Contact your workspace
            administrator to update or remove your account data.
          </P>
        </section>
      </article>
    </PublicWrapper>
  );
}
