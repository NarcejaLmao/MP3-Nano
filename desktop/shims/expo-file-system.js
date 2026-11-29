// Desktop stand-in for expo-file-system (only used by the web/Electron build, see metro.config.js).
// Same function names and behaviour as the parts of the Expo API this app uses; the real work happens in desktop/main.js.
const d = typeof window !== 'undefined' ? window.desktop : null;
const need = () => { if (!d) throw new Error('The desktop bridge is not available (run MP3 Nano through Electron)'); return d; };

export const documentDirectory = d ? d.info.docsUri : 'mp3nano://docs/';
export const cacheDirectory = d ? d.info.cacheUri : 'mp3nano://cache/';
export const EncodingType = { UTF8: 'utf8', Base64: 'base64' };

export const readAsStringAsync = (uri, o = {}) => need().fs.read(uri, { encoding: o.encoding || 'utf8', position: o.position, length: o.length });
export const writeAsStringAsync = (uri, data, o = {}) => need().fs.write(uri, data, { encoding: o.encoding || 'utf8' });
export const moveAsync = ({ from, to }) => need().fs.move(from, to);
export const copyAsync = ({ from, to }) => need().fs.copy(from, to);
export const deleteAsync = (uri, o = {}) => need().fs.delete(uri, { idempotent: !!o.idempotent });
export const makeDirectoryAsync = (uri, o = {}) => need().fs.mkdir(uri, { intermediates: !!o.intermediates });
export const readDirectoryAsync = async (uri) => (await need().fs.readdir(uri)).map((e) => e.name);
export const getInfoAsync = (uri) => need().fs.info(uri);
export const getContentUriAsync = async (uri) => uri;

// "Storage Access Framework" is Android's folder picker. On desktop it is a normal folder dialog, and the
// folder and its files are addressed with file:// uris.
export const StorageAccessFramework = {
  requestDirectoryPermissionsAsync: async () => {
    const dir = await need().dialog.pickFolder();
    return dir ? { granted: true, directoryUri: dir } : { granted: false };
  },
  // full uris of what is inside the folder (folders end with "/", so they are never mistaken for a song)
  readDirectoryAsync: async (dirUri) => {
    const items = await need().fs.readdir(dirUri);
    return Promise.all(items.map((e) => need().fs.child(dirUri, e.name, e.dir)));
  },
  createFileAsync: (dirUri, name, mime) => need().dialog.createFile(dirUri, name, mime),
  getInfoAsync,
  readAsStringAsync,
  writeAsStringAsync,
  deleteAsync,
};

export default {
  documentDirectory, cacheDirectory, EncodingType, readAsStringAsync, writeAsStringAsync, moveAsync, copyAsync, deleteAsync,
  makeDirectoryAsync, readDirectoryAsync, getInfoAsync, getContentUriAsync, StorageAccessFramework,
};
