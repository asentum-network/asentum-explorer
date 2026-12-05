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
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-3 font-bold">
            Testnet faucet
          </p>
          <h1 className="fig text-[36px] md:text-[44px] font-bold text-[#323232] leading-tight">
            The faucet has moved
          </h1>
          <p className="text-[13px] text-[#6A6A66] mt-4 leading-relaxed max-w-xl font-medium">
            Testnet ASE is now handed out from the airdrop dashboard. Sign in, link your
            ase1 wallet and use the faucet there. Drips are 5 ASE, once every 60 minutes
            per address.
          </p>
        </div>

        <div className="border border-[#29995C] rounded-sm p-6 md:p-8 bg-white">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#29995C] mb-2 font-bold">
            Faucet is on the airdrop dashboard
          </p>
          <p className="text-[13px] text-[#323232] leading-relaxed font-medium">
            Every drip from the dashboard also counts towards your testnet XP.
          </p>
          <div className="flex flex-wrap items-center gap-3 mt-6">
            <a
              href={DASHBOARD_URL}
              className="text-[12px] font-medium bg-[#4949DF] text-white px-2.5 py-1 rounded-full hover:bg-[#3B3BC4] transition-colors"
            >
              Open the airdrop dashboard
            </a>
            <a
              href={DOCS_URL}
              className="font-dm-mono text-[12px] text-[#55554F] hover:text-[#4949DF] hover:underline underline-offset-4"
            >
              Faucet docs
            </a>
          </div>
        </div>

        <div className="dash-border-t mt-12 pt-8">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-3 font-bold">
            Other ways to get testnet ASE
          </p>
          <ul className="text-[13px] text-[#55554F] leading-relaxed space-y-2 font-medium">
            <li>
              · In Telegram: <a href={TELEGRAM_URL} className="text-[#323232] hover:underline underline-offset-4">@AsentumBot</a>, then Faucet (5 ASE).
            </li>
            <li>· Running a validator: the installer and the Operator app fund the node for you.</li>
          </ul>
        </div>
      </div>
    </Layout>
  );
}
