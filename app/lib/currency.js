export function getCurrencyExponent(currencyCode) {
  const code =
    typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "";
  switch (code) {
    case "BIF":
    case "CLP":
    case "DJF":
    case "GNF":
    case "ISK":
    case "JPY":
    case "KMF":
    case "KRW":
    case "PYG":
    case "RWF":
    case "UGX":
    case "VND":
    case "VUV":
    case "XAF":
    case "XOF":
    case "XPF":
      return 0;
    case "BHD":
    case "IQD":
    case "JOD":
    case "KWD":
    case "LYD":
    case "OMR":
    case "TND":
      return 3;
    default:
      return 2;
  }
}

export function formatMinorUnits(minor, currencyCode = "USD") {
  if (!Number.isInteger(minor) || minor < 0) {
    return "";
  }
  const exponent = getCurrencyExponent(currencyCode);
  if (exponent === 0) {
    return String(minor);
  }
  const digits = String(minor).padStart(exponent + 1, "0");
  const splitAt = digits.length - exponent;
  return `${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`;
}
