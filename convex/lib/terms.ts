// MT4 step 4: the terms someone agrees to when they make a business. None yet: Heston's lawyer writes them (MT4-D7), and
// until then the tick-box doesn't show and sign-up can't be opened on the live site. When they're ready, put their version
// (the date they start) and address here: the box shows, and each new business keeps which version its owner agreed to, and when.
export type Terms = { version: string; url: string };
export const TERMS: Terms | null = null as Terms | null;
