// Browser tab titles. Browser-safe; shared by the page metadata and the language switch
// so the title a visitor sees never changes on its own after the page loads.

import type { Lang } from '../data/deshiGeeData';

export const SITE_TITLE_BN = 'Deshi Gee — খাঁটি গাওয়া ঘির বিশ্বস্ত ঠিকানা';
export const SITE_TITLE_EN = 'Deshi Gee — Pure Artisanal Cow Ghee';

/** The title the server renders. The site opens in Bangla, so this is also the Bangla tab title. */
export const SITE_TITLE = `${SITE_TITLE_BN} | Pure Artisanal Cow Ghee`;

export function tabTitle(lang: Lang): string {
  return lang === 'bn' ? SITE_TITLE : SITE_TITLE_EN;
}
