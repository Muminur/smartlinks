const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** "US" becomes "United States"; a value that is not a region code is returned as it came */
export function countryName(code: string): string {
  try {
    return regionNames.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}
