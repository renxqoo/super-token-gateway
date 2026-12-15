import { Spinner } from '../../../components/ui/spinner';

export function PaymentCheckoutLoading({ label }: { label: string }) {
  return (
    <main className="text-foreground" style={{ display: 'contents' }}>
      <Spinner aria-label={label} className="size-6" />
    </main>
  );
}
