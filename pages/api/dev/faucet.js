// asentum-explorer · Faucet relay, retired 2026-09-20.
//
// This route used to forward tokenless web requests to the validator faucet
// tier. It was drained at about 300 drips of 600 ASE an hour by one operator
// rotating addresses and IPs. The faucet now lives on the airdrop dashboard
// (5 ASE per linked wallet) and the validator tier is only reachable with
// the installer token through the gateway. nginx also answers 410 for this
// path before it reaches Next.js; this stub is the second lock.

export default function handler(req, res) {
  res.status(410).json({
    accepted: false,
    reason: 'this faucet has moved to https://airdrop.asentum.com',
  });
}
