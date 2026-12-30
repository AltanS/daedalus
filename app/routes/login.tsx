import type { SubmissionResult } from '@conform-to/react';
import type { Route } from './+types/login';
import type { MetaFunction } from 'react-router';
import { getFormProps, getInputProps, useForm } from '@conform-to/react';
import { parseWithZod } from '@conform-to/zod/v4';
import { Form, Link, redirect, useActionData, useNavigation } from 'react-router';
import { Loader2 } from 'lucide-react';
import { z } from 'zod';
import { authenticator } from '#app/services/auth.server';
import { sessionStorage } from '#app/services/session.server';
import { Button } from '#app/components/ui/button';
import { Input } from '#app/components/ui/input';
import { Label } from '#app/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#app/components/ui/card';
import PublicWrapper from '#app/components/public-wrapper';
import { useFormField } from '#app/hooks/use-form-field';

export const meta: MetaFunction = () => {
  return [{ title: 'Login | Daedalus' }];
};

const schema = z.object({
  email: z.email(),
  password: z.string().min(1, 'Password is required'),
  redirectTo: z.string().optional(),
});

export const handle = {
  title: 'Login',
};

function safeRedirectTo(raw: string | null | undefined, fallback = '/dashboard'): string {
  if (!raw) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return fallback;
  }
  if (raw === '/login' || raw.startsWith('/login?') || raw === '/logout') {
    return fallback;
  }
  return raw;
}

export async function action({ request }: Route.ActionArgs) {
  const clonedRequest = request.clone();
  const formData = await request.formData();
  const submission = parseWithZod(formData, { schema });

  if (submission.status !== 'success') {
    return submission.reply();
  }

  const queryRedirect = new URL(request.url).searchParams.get('redirectTo');
  const redirectTo = safeRedirectTo(submission.value.redirectTo ?? queryRedirect);

  try {
    const user = await authenticator.authenticate('user-pass', clonedRequest);
    const session = await sessionStorage.getSession(clonedRequest.headers.get('cookie'));
    session.set('user', user);

    return redirect(redirectTo, {
      headers: { 'Set-Cookie': await sessionStorage.commitSession(session) },
    });
  } catch (error) {
    const message =
      error instanceof Error && error.message === 'Account Deactivated'
        ? 'Your account has been deactivated. Please contact support.'
        : 'Invalid email or password';

    return {
      status: 'error',
      error: {
        'login-error': [message],
      },
    } satisfies SubmissionResult;
  }
}

export async function loader({ request }: Route.LoaderArgs) {
  const redirectTo = safeRedirectTo(new URL(request.url).searchParams.get('redirectTo'));
  const session = await sessionStorage.getSession(request.headers.get('cookie'));
  const user = session.get('user');

  if (user) {
    throw redirect(redirectTo);
  }

  return { redirectTo };
}

export default function Login({ loaderData }: Route.ComponentProps) {
  const { redirectTo } = loaderData;
  const lastResult = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';
  const [persistedEmail, setPersistedEmail] = useFormField('login', 'email', '');
  const [form, fields] = useForm({
    lastResult,
    onValidate({ formData }) {
      return parseWithZod(formData, { schema });
    },
    shouldValidate: 'onBlur',
    defaultValue: {
      email: persistedEmail,
    },
  });

  return (
    <PublicWrapper>
      <main className="flex min-h-[60vh] items-center justify-center">
        <div className="w-full max-w-sm">
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader className="text-center">
                <CardTitle className="text-xl">Welcome back</CardTitle>
                <CardDescription>Sign in to your Daedalus account</CardDescription>
              </CardHeader>
              <CardContent>
                <Form
                  method="post"
                  {...getFormProps(form)}
                  onChange={(event) => {
                    // Read the field off the form itself rather than narrowing
                    // the event target, which is only typed as an EventTarget.
                    const email = z
                      .string()
                      .safeParse(new FormData(event.currentTarget).get(fields.email.name));
                    if (email.success) setPersistedEmail(email.data);
                  }}
                >
                  <input type="hidden" name="redirectTo" value={redirectTo} />
                  <div className="grid gap-5">
                    {lastResult?.error?.['login-error'] && (
                      <div className="rounded-md bg-red-50 p-3 text-center text-sm text-red-600 dark:bg-red-950/60 dark:text-red-400">
                        {lastResult.error['login-error']}
                      </div>
                    )}
                    <div className="grid gap-4">
                      <div className="grid gap-2">
                        <Label htmlFor={fields.email.id}>Email</Label>
                        <Input
                          {...getInputProps(fields.email, { type: 'email' })}
                          placeholder="you@example.com"
                          autoComplete="email"
                          className={!fields.email.valid ? 'border-red-500' : ''}
                        />
                        {fields.email.errors && (
                          <p className="text-sm text-red-500">{fields.email.errors}</p>
                        )}
                      </div>
                      <div className="grid gap-2">
                        <div className="flex items-center justify-between">
                          <Label htmlFor={fields.password.id}>Password</Label>
                          <Link
                            to="/forgot-password"
                            className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                          >
                            Forgot password?
                          </Link>
                        </div>
                        <Input
                          {...getInputProps(fields.password, { type: 'password' })}
                          autoComplete="current-password"
                          className={!fields.password.valid ? 'border-red-500' : ''}
                        />
                        {fields.password.errors && (
                          <p className="text-sm text-red-500">{fields.password.errors}</p>
                        )}
                      </div>
                      <Button type="submit" className="w-full" disabled={isSubmitting}>
                        {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {isSubmitting ? 'Signing in...' : 'Sign in'}
                      </Button>
                    </div>
                    <div className="text-center text-sm text-muted-foreground">
                      Don&apos;t have an account?{' '}
                      <Link
                        to="/register"
                        className="text-foreground underline underline-offset-4"
                      >
                        Sign up
                      </Link>
                    </div>
                  </div>
                </Form>
              </CardContent>
            </Card>
            <div className="text-balance text-center text-xs text-muted-foreground [&_a]:underline [&_a]:underline-offset-4 [&_a]:hover:text-primary">
              By signing in, you agree to our <Link to="/terms">Terms of Service</Link> and{' '}
              <Link to="/privacy">Privacy Policy</Link>.
            </div>
          </div>
        </div>
      </main>
    </PublicWrapper>
  );
}
