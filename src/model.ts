export type Meta={title:string;tag:string;path:string;timestamp:number;created_at:string;year:number};
export type Phase='metadata'|'content'|'images'|'upload'|'sync'|'write'|'push'|'deploy'|'deploying'|'rss'|'rssPush'|'complete';
export type Draft={id:string;phase:Phase;meta?:Meta;content?:string;baseline?:string;commit?:string;rssBase?:string;rssCommit?:string;cid?:string;warning?:string;error?:string;standalone?:boolean;retryDeploy?:boolean};
export function metadata(text:string,now=new Date()):Meta{
  const match=/^\s*title:\s*([^;]+);\s*tag:\s*([^;]+);\s*path:\s*([^;]+)\s*$/i.exec(text);
  if(!match)throw new Error('Use: title: xxx; tag: xxx; path: xxx');
  const [,t,g,p]=match;const title=t.trim(),tag=g.trim(),path=p.trim();
  if(!title||!tag||title.length>300||tag.length>100||/[\x00-\x1f\x7f]/.test(title+tag)||! /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(path))
    throw new Error('Invalid metadata. Use a short title, tag, and a path containing only letters, numbers, underscores or hyphens.');
  return {title,tag,path,timestamp:Math.floor(now.getTime()/1000),created_at:now.toISOString().slice(0,19).replace('T',' '),year:now.getUTCFullYear()};
}
export function prepareMarkdown(markdown:string,meta:Meta){
  if(!markdown.trim()||markdown.includes('\0'))throw new Error('Send non-empty UTF-8 Markdown.');
  const source=markdown.replace(/^\uFEFF/,'');
  const date='*Created at '+meta.created_at+' UTC*';
  const title=/^# [^\r\n]+(?:\r?\n|$)/.exec(source);
  const hasDate=/^\*Created at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\*\s*$/m.test(source);
  if(hasDate)return source;
  if(title)return source.slice(0,title[0].length).trimEnd()+'\n\n'+date+'\n\n'+source.slice(title[0].length).replace(/^\r?\n/,'');
  return '# '+meta.title+'\n\n'+date+'\n\n'+source;
}
// Check ordinary local Markdown image links; absolute URLs and inline data are not local files.
export function missingImages(markdown:string,names:string[]){
  const missing=new Set<string>();
  for(const m of markdown.matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/g)){
    const raw=m[1]||m[2];if(/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw))continue;
    let name:string;try{name=decodeURIComponent(raw.split(/[?#]/)[0]).replace(/^\.\//,'');}catch{name=raw;}
    if(!names.includes(name))missing.add(name);
  }
  return [...missing];
}
