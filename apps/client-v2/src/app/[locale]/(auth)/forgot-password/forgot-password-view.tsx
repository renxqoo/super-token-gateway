'use client';

import { useState, useTransition } from 'react';
import { Button } from '../../../../components/ui/button';
import { Card } from '../../../../components/ui/card';
import { Input } from '../../../../components/ui/input';
import { SiteFrame } from '../../../../components/layout/site-frame';
import { toast } from '../../../../components/ui/toast';
import { Link, useRouter } from '../../../../lib/navigation';
import { confirmPasswordResetAction, requestPasswordResetAction } from '../../../_actions/auth';

export function ForgotPasswordView() {
  const router = useRouter();
  const [step, setStep] = useState<'request' | 'confirm'>('request');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <SiteFrame standalone>
      <div className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-16">
        <Card className="ambient-card w-full rounded-[24px] border-0 p-8 space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Reset Password</h1>
            <p className="mt-1.5 text-sm text-on-surface-variant">
              {step === 'request'
                ? 'Enter your account email to receive a 6-digit reset verification code.'
                : 'Enter the verification code sent to your email and choose a new password.'}
            </p>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}

          {step === 'request' ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                startTransition(async () => {
                  const res = await requestPasswordResetAction(email);
                  if (res.ok) {
                    setStep('confirm');
                    toast.add({
                      title: 'Verification code sent if account exists',
                      type: 'success',
                    });
                  } else {
                    setError(res.error.message ?? 'Could not send reset email');
                  }
                });
              }}
            >
              <div className="space-y-1.5">
                <label htmlFor="reset-email" className="text-xs font-semibold text-foreground">
                  Email
                </label>
                <Input
                  id="reset-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  disabled={pending}
                />
              </div>
              <Button
                type="submit"
                disabled={pending || !email.trim()}
                className="h-11 w-full rounded-full"
              >
                Send Verification Code
              </Button>
            </form>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                startTransition(async () => {
                  const res = await confirmPasswordResetAction({ email, code, newPassword });
                  if (res.ok) {
                    toast.add({ title: 'Password updated. Please sign in.', type: 'success' });
                    router.replace('/login');
                  } else {
                    setError(res.error.message ?? 'Invalid or expired verification code');
                  }
                });
              }}
            >
              <div className="space-y-1.5">
                <label htmlFor="reset-code" className="text-xs font-semibold text-foreground">
                  6-Digit Code
                </label>
                <Input
                  id="reset-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456"
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="reset-pw" className="text-xs font-semibold text-foreground">
                  New Password (min 8 chars)
                </label>
                <Input
                  id="reset-pw"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={pending}
                />
              </div>
              <Button
                type="submit"
                disabled={pending || !code.trim() || newPassword.length < 8}
                className="h-11 w-full rounded-full"
              >
                Update Password
              </Button>
            </form>
          )}

          <div className="text-center text-sm">
            <Link href="/login" className="font-medium text-primary hover:underline">
              Back to Sign In
            </Link>
          </div>
        </Card>
      </div>
    </SiteFrame>
  );
}
