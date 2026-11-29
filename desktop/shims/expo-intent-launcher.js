// Android-only (opens the APK installer); never used on desktop, where updates go through desktop/main.js.
export async function startActivityAsync() { throw new Error('Not available on desktop'); }
export default { startActivityAsync };
