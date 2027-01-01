import { Link } from 'react-router-dom';
import { paths } from '@/routes/paths';
import { AuthShell } from './AuthShell';

export default function ForgotPasswordPage() {
  return (
    <AuthShell title="Forgot your password?" subtitle="Ask a super admin to set a new one for you.">
      <p className="text-sm text-slate-600">
        They can do it in Settings → Administrators → Add administrator, using your email address and a new password.
        After signing in, change it under Settings → Your password.
      </p>
      <Link to={paths.login} className="mt-5 block text-center text-sm text-trace-dark hover:underline">Back to sign in</Link>
    </AuthShell>
  );
}
