/**
 * Spread on a multiline TextInput to give it paseo-textarea's editing keys (list continuation,
 * indent, line move, bracket wrapping, …) when that plugin is installed; without it, nothing
 * happens. React Native Web renders `dataSet` as the `data-paseo-textarea` attribute that
 * paseo-textarea looks for. React Native's types do not list `dataSet`, hence the cast.
 */
export const textareaKeys = { dataSet: { paseoTextarea: "" } } as {};
