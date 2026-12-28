import { randomInt } from "node:crypto";

const CUSTOMER_NUMBER_PREFIX = "CUS";
const FIRST_SEGMENT_MAX = 100_000_000;
const SECOND_SEGMENT_MAX = 1_000_000_000;

/**
 * Generates a non-sequential customer number.
 *
 * Format: CUS + 17 numeric digits.
 * Example: CUS01234567890123456
 */
export function generateCustomerNumber(): string {
  const firstSegment = randomInt(0, FIRST_SEGMENT_MAX)
    .toString()
    .padStart(8, "0");

  const secondSegment = randomInt(0, SECOND_SEGMENT_MAX)
    .toString()
    .padStart(9, "0");

  return `${CUSTOMER_NUMBER_PREFIX}${firstSegment}${secondSegment}`;
}