export function KnowveraLogo({ tone = 'dark', size = 'md', showTagline = false }) {
  const isLightOnDark = tone === 'light';
  const markSize = size === 'lg' ? 'h-9 w-9' : size === 'sm' ? 'h-6 w-6' : 'h-7 w-7';
  const textSize = size === 'lg' ? 'text-xl' : size === 'sm' ? 'text-sm' : 'text-base';

  return (
    <div className="inline-flex items-center gap-2.5">
      <svg
        viewBox="0 0 36 36"
        aria-hidden="true"
        className={`${markSize} shrink-0`}
        fill="none"
      >
        <rect
          x="1"
          y="1"
          width="34"
          height="34"
          rx="9"
          fill={isLightOnDark ? '#839958' : '#0A3323'}
        />
        <path
          d="M11 9.5V26.5M11 18L21.5 9.5M15.5 14.5L24.5 26.5"
          stroke={isLightOnDark ? '#0A3323' : '#F7F4D5'}
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="25.5" cy="11" r="2.2" fill={isLightOnDark ? '#F7F4D5' : '#D3968C'} />
      </svg>
      <div className="min-w-0">
        <div
          className={`font-semibold tracking-tight leading-none ${textSize} ${
            isLightOnDark ? 'text-[#F7F4D5]' : 'text-[#0A3323]'
          }`}
        >
          Knowvera
        </div>
        {showTagline && (
          <div
            className={`mt-1 text-[11px] leading-tight ${
              isLightOnDark ? 'text-[#F7F4D5]/75' : 'text-[#5C7466]'
            }`}
          >
            Knowledge Intelligence Platform
          </div>
        )}
      </div>
    </div>
  );
}
