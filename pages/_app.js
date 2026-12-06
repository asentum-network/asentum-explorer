import '@/styles/globals.css';
import { AsentumProvider, ConnectModal } from '@asentum/connect';
import { RPC_URL } from '@/lib/rpc';
import ThemeToggle from '@/components/ThemeToggle';

// Wallet connect for governance votes. The provider reads and signs against
// the same node base the explorer already uses. ConnectModal is mounted once
// here (the header uses a custom trigger), so connect and the session-expired
// reconnect prompt both open it.
export default function App({ Component, pageProps }) {
  return (
    <AsentumProvider
      rpc={RPC_URL.replace(/\/+$/, '')}
      dappName="Asentum Explorer"
      telegramBot="AsentumBot"
      persist
    >
      <Component {...pageProps} />
      <ConnectModal />
      <ThemeToggle />
    </AsentumProvider>
  );
}
