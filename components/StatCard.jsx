export default function StatCard({ label, value, sub, color }) {
  return (
    <div className="rounded-[24px] md:rounded-[28px] bg-[#F3F5F9] p-6 md:p-7 flex-1 min-w-0">
      <p className="text-[14px] md:text-[15px] font-semibold text-[#6A6A66]">{label}</p>
      <p
        className="fig mt-1 text-[26px] md:text-[34px] font-bold tracking-tight tabular-nums break-words"
        style={{ color: color || 'var(--x-323232)' }}
      >
        {value}
      </p>
      {sub && <p className="text-[13px] md:text-[14px] font-semibold text-[#6A6A66] mt-0.5 break-words">{sub}</p>}
    </div>
  );
}
