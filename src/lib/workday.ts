import { chooseOption, norm } from './text';

export const WORKDAY_FIELD = '[data-automation-id^="formField-"]';
export const WORKDAY_PROMPT = '[data-automation-id="multiSelectContainer"]';
export const WORKDAY_SELECTION = '[data-automation-id="selectedItem"]';
export const WORKDAY_DATE_MONTH = 'input[data-automation-id="dateSectionMonth-input"], input[id*="dateSectionMonth"]';
const DATE_YEAR = 'input[data-automation-id="dateSectionYear-input"], input[id*="dateSectionYear"]';
const DATE_DAY = 'input[data-automation-id="dateSectionDay-input"], input[id*="dateSectionDay"]';

export function workdayApplication(doc: Document): HTMLElement | null {
  const progress = doc.querySelector('[data-automation-id="progressBar"]');
  return progress?.closest<HTMLElement>('[data-automation-id="applyFlowPage" i]') ?? null;
}

export function workdayKey(el: HTMLElement): string | undefined {
  const field = el.closest<HTMLElement>(WORKDAY_FIELD);
  for (const id of [el.dataset.automationId, field?.dataset.automationId]) {
    const name = id?.replace(/^(legalNameSection_|addressSection_|formField-(legalName--)?)/, '') ?? '';
    if (/^(firstName|lastName|email|city|postalCode|country)$/.test(name)) return name;
    if (name === 'addressLine1') return 'address1';
    if (name === 'countryRegion') return 'state';
    if (name === 'phone-number' || name === 'phoneNumber') return 'phone';
  }
  return undefined;
}

export function workdayDial(el: HTMLElement): boolean {
  return el.matches('[data-automation-id="phone-country-code"], #phoneNumber--countryPhoneCode') ||
    !!el.closest('[data-automation-id="formField-countryPhoneCode"]');
}

export function workdaySource(el: HTMLElement): boolean {
  return !!el.closest('[data-automation-id="formField-source"]') || el.id === 'source--source';
}

export function workdayDateParts(el: HTMLElement) {
  const month = el.querySelector<HTMLInputElement>(WORKDAY_DATE_MONTH);
  const year = el.querySelector<HTMLInputElement>(DATE_YEAR);
  const day = el.querySelector<HTMLInputElement>(DATE_DAY);
  return month && year ? { month, year, day } : null;
}

export function workdayDateValue(value: string) {
  const iso = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(value);
  const monthYear = /^(\d{1,2})[./](\d{4})$/.exec(value);
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const year = iso?.[1] ?? monthYear?.[2] ?? german?.[3] ?? us?.[3];
  const month = iso?.[2] ?? monthYear?.[1] ?? german?.[2] ?? us?.[1];
  const day = iso?.[3] ?? german?.[1] ?? us?.[2];
  if (!year || !month || Number(year) < 1 || Number(month) < 1 || Number(month) > 12) return null;
  if (day && (Number(day) < 1 || Number(day) > 31)) return null;
  return { year, month: month.padStart(2, '0'), day: day?.padStart(2, '0') };
}

export function workdayPhone(value: string) {
  const international = /^(?:\+|00)\s*(.*)$/.exec(value);
  if (!international?.[1]) return { number: value.replace(/\D/g, ''), dial: '' };
  const digits = international[1].replace(/\(0\)/g, '').replace(/\D/g, '');
  const dial = /^(?:[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1-46]|9[0-58]|[2-689]\d{2})/.exec(digits)?.[0] ?? '';
  return { number: dial ? digits.slice(dial.length) : '', dial };
}

export function workdayOptionDial(text: string): string {
  return /(?:^|[\s(])\+(\d{1,3})(?!\d)/.exec(text)?.[1] ?? '';
}

const regionNames = ['en', 'de'].map((locale) => new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' }));

export function chooseWorkdayCountry(options: string[], country: string): number {
  if (!options.length) return -1;
  const value = norm(country);
  const direct = value.length === 2 ? options.findIndex((option) => norm(option) === value) : chooseOption(options, country);
  if (direct >= 0) return direct;
  for (const first of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    for (const second of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const code = first + second;
      const names = regionNames.flatMap((names) => names.of(code) ?? []);
      if (value !== norm(code) && !names.some((name) => value === norm(name))) continue;
      for (const name of names) {
        const index = chooseOption(options, name);
        if (index >= 0) return index;
      }
      return -1;
    }
  }
  return -1;
}
