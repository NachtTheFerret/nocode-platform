/**
 * « de Boutique », « d'Atelier »: French joins « de » to a name that starts with a vowel. Written
 * `{{name, of}}` in a French text.
 */
export function ofName(name: string) {
  return /^[aeiouyàâäéèêëîïôöùûüœæ]/i.test(name) ? `d'${name}` : `de ${name}`;
}
