/**
 * Copyright (c) 2023 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * The parts of xterm.js's internal src/common/services/UnicodeService.ts and Services.ts that
 * the addon imports; an addon built outside the xterm.js repository cannot reach them.
 */

export type UnicodeCharProperties = number;
export type UnicodeCharWidth = 0 | 1 | 2;

export const UnicodeService = {
  extractShouldJoin(value: UnicodeCharProperties): boolean {
    return (value & 1) !== 0;
  },
  extractWidth(value: UnicodeCharProperties): UnicodeCharWidth {
    return ((value >> 1) & 0x3) as UnicodeCharWidth;
  },
  extractCharKind(value: UnicodeCharProperties): number {
    return value >> 3;
  },
  createPropertyValue(state: number, width: number, shouldJoin: boolean = false): UnicodeCharProperties {
    return ((state & 0xffffff) << 3) | ((width & 3) << 1) | (shouldJoin ? 1 : 0);
  },
};
