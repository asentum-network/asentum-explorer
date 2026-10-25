// asentum-explorer · Faucet notice.
//
// The public drip moved to the airdrop dashboard on 2026-09-19. This page
// stays at /faucet so old links and the nav item keep working, and tells
// people where the faucet lives now.
//
// milkie · 2026

import Layout from '@/components/Layout';

const DASHBOARD_URL = 'https://airdrop.asentum.com';
const TELEGRAM_URL = 'https://t.me/AsentumBot';
const DOCS_URL = 'https://asentum.com/docs/faucet';

export default function Faucet() {
  return (
    <Layout>
      <div className="px-[6%] py-12 max-w-3xl mx-auto">
        <div className="dash-border-b pb-8 mb-10">
          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">
            Testnet faucet
          </p>
          <h1 className="font-plus text-[36px] md:text-[44px] font-bold text-white leading-tight">
            The faucet has moved
          </h1>
          <p className="font-dm-mono text-[13px] text-[#7D7D7D] mt-4 leading-relaxed max-w-xl">
            Testnet ASE is now handed out from the airdrop dashboard. Sign in, link your
            ase1 wallet and use the faucet there. Drips are 5 ASE, once every 60 minutes
            per address.
          </p>
        </div>

        <div className="border border-[#26CC6B] rounded-sm p-6 md:p-8 bg-[#0A0A0A]">
          <p className="font-dm-mono text-[11px] uppercase tracking-[0.15em] text-[#26CC6B] mb-2">
            Faucet is on the airdrop dashboard
          </p>
          <p className="font-dm-mono text-[13px] text-white leading-relaxed">
            Every drip from the dashboard also counts towards your testnet XP.
          </p>
          <div className="flex flex-wrap items-center gap-3 mt-6">
            <a
              href={DASHBOARD_URL}
              className="font-dm-mono text-[12px] tracking-[0.15em] uppercase font-medium bg-white text-black px-6 py-3 rounded-sm hover:bg-[#E5E5E5] transition-colors"
            >
              Open the airdrop dashboard
            </a>
            <a
              href={DOCS_URL}
              className="font-dm-mono text-[12px] text-[#A1A1A6] hover:text-white underline underline-offset-4"
            >
              Faucet docs
            </a>
          </div>
        </div>

        <div className="dash-border-t mt-12 pt-8">
          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">
            Other ways to get testnet ASE
          </p>
          <ul className="font-dm-mono text-[13px] text-[#A1A1A6] leading-relaxed space-y-2">
            <li>
              · In Telegram: <a href={TELEGRAM_URL} className="text-white underline underline-offset-4">@AsentumBot</a>, then Faucet (5 ASE).
            </li>
            <li>· Running a validator: the installer and the Operator app fund the node for you.</li>
          </ul>
        </div>
      </div>
    </Layout>
  );
}
