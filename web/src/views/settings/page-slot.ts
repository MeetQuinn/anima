import { createContext } from 'react';

/** Where the shell keeps a page's own action: beside the title, or in the bar on a phone.
 *  Undefined outside the shell; null until the place exists. */
export const PageActionSlot = createContext<HTMLElement | null | undefined>(undefined);
