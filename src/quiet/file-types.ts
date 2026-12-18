export const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;
export const PART_BYTES = 8 * 1024 * 1024;
export const BINARY = 'application/octet-stream';
const video: Record<string,string> = {
  mov:'quicktime', qt:'quicktime', mp4:'mp4', m4v:'mp4', webm:'webm', ogv:'ogg'
};
const audio: Record<string,string> = {
  mp3:'mpeg', m4a:'mp4', aac:'aac', flac:'flac', wav:'wav', ogg:'ogg',
  oga:'ogg', opus:'ogg', weba:'webm', aiff:'aiff', aif:'aiff', caf:'x-caf'
};
const groups = {
  exe:'exe msi apk dmg appimage deb rpm pkg',
  pdf:'pdf', txt:'txt log text', md:'md markdown mdx',
  archive:'zip 7z rar tar gz bz2 xz tgz zst tbz2 txz',
  document:'doc docx odt rtf pages', spreadsheet:'xls xlsx ods csv tsv numbers',
  presentation:'ppt pptx odp key', ebook:'epub mobi azw azw3 fb2',
  code:'ts tsx js jsx py rs go java cpp c h cs php rb sh json xml html css sql yaml yml toml vue swift kt'
};
const extensions = new Map(Object.entries(groups).flatMap(([icon,list]) =>
  list.split(' ').map(ext=>[ext,icon] as const)));
const extension=(name:string)=>name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || '';
export function fileIcon(name:string,type:string) {
  const ext=extension(name);
  if(type.startsWith('video/') && ext!=='m4a')return 'video';
  return type.startsWith('audio/') || Object.hasOwn(audio,ext) ? 'audio' : extensions.get(ext) || 'file';
}
export function supportedType(type:string) {
  return type===BINARY || /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|ogg|quicktime)|audio\/(mpeg|mp4|aac|flac|wav|ogg|webm|aiff|x-caf))$/.test(type);
}
// Unknown formats, including active content, are downloads only.
export function attachmentType(file:Pick<File,'name'|'type'>) {
  const type=file.type.toLowerCase().split(';')[0].trim();
  if(extension(file.name)==='m4a' && !type.startsWith('image/'))return 'audio/mp4';
  if(type!==BINARY && supportedType(type))return type;
  const ext=extension(file.name);
  if(Object.hasOwn(video,ext))return 'video/'+video[ext];
  return Object.hasOwn(audio,ext)?'audio/'+audio[ext]:BINARY;
}
export function safeName(name:string){
  return name.replace(/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/g,'_').trim().slice(0,255).replace(/^\.+$/,'') || 'file';
}
export function fileSize(bytes:number){
  if(bytes<1024)return bytes+' B';
  return bytes<1048576?(bytes/1024).toFixed(1)+' KB':(bytes/1048576).toFixed(1)+' MB';
}

