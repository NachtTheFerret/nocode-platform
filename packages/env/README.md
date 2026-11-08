# @repo/env

Briques t3-env communes : le type `RuntimeEnv` et le bloc `nodeEnv()` (`NODE_ENV`). Chaque
package exporte son propre bloc sous forme de fonction de `runtimeEnv` (`dbEnv()`,
`loggerEnv()`…), ce qui permet aux tests de passer leurs valeurs ; chaque app les compose avec
`extends`.
