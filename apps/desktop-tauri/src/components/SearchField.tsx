import { Search } from 'lucide-react';

/** What narrows a list, in the toolbar of its page. */
export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-glass-edge bg-glass-hover px-3.5 text-muted transition-colors focus-within:border-ink/25">
      <Search size={14} aria-hidden="true" className="shrink-0" />
      <input
        type="search"
        aria-label={label}
        placeholder="Search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted"
      />
    </label>
  );
}
