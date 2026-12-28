/** Shared surface and rows for popovers that choose a value, including model and effort menus. */
const popup = 'overflow-hidden text-[13px] text-ink outline-none';
export const choicePopup = `glass-popup ${popup}`;
export const composerPopup = `glass rounded-composer ${popup}`;

const option =
  'flex min-h-8 min-w-0 cursor-pointer items-center gap-2.5 px-2.5 text-left text-ink outline-none select-none';
export const choiceOption = `${option} rounded-option-spaced`;
export const composerOption = `${option} rounded-full`;
