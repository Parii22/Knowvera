const VARIANT_CLASSES = {
  neutral: 'bg-[#EFECC9] text-[#3B5748] border-[#0A3323]/15',
  success: 'bg-[#E5EFE0] text-[#164A2C] border-[#164A2C]/25',
  warning: 'bg-[#F4E9CC] text-[#6B4411] border-[#6B4411]/25',
  danger: 'bg-[#F6E2DF] text-[#7E2620] border-[#7E2620]/25',
  info: 'bg-[#839958]/20 text-[#0A3323] border-[#839958]/45',
  accent: 'bg-[#D3968C]/25 text-[#5E2B24] border-[#D3968C]/55',
};

export function StatusBadge({ label, variant = 'neutral' }) {
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${
        VARIANT_CLASSES[variant] || VARIANT_CLASSES.neutral
      }`}
    >
      {label}
    </span>
  );
}
