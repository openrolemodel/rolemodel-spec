import { importsOf } from "./namespaces.mjs";
import {isMap, isSeq, parseDocument} from "yaml";

export class CompilationError extends Error {
  constructor(diagnostics, message = diagnostics.map(d=>d.message).join("\n")) {
    super(message);
    this.name = "CompilationError";
    this.diagnostics = diagnostics;
  }
}

// Look for a single close spelling. Avoid guessing between equally good matches.
export function suggestion(word, choices) {
  if (typeof word!=="string" || !word || word.length>100) return;
  const max = Math.min(3,Math.ceil(word.length / 4));
  let best = max+1, match;
  for (const option of new Set(choices)) {
    if (typeof option!=="string" || Math.abs(option.length-word.length)>max) continue;
    let row = Array.from({length:option.length+1},(_,i)=>i);
    let preceding, prior;
    for (const c of word.toLowerCase()) {
      const next=[row[0]+1];
      for(let i=0;i<option.length;i++)
        next.push(Math.min(row[i+1]+1,next[i]+1,row[i]+Number(c!==option[i].toLowerCase())));
      if(preceding) for(let i=1;i<option.length;i++)
        if(option[i].toLowerCase()===prior && option[i-1].toLowerCase()===c)
          next[i+1]=Math.min(next[i+1],preceding[i-1]+1);
      prior=c;
      preceding=row;
      row=next;
    }
    const score = row.at(-1);
    if (score===best) match=undefined;
    if (score<best) {best=score;match=option;}
  }
  if(match && match!==word) return 'Did you mean "' + match + '"?';
}

export function issuesOf(error) {
  if(error.diagnostics) return error.diagnostics;
  const issue = {code:error.code ?? "authoring.invalid",message:error.message,...error.issue};
  if(error.pos) issue.range=error.pos;
  if(error.message==="Specify activation") issue.help="Set activation on the capability or at the top of the module.";
  if(error.message.startsWith("Duplicate reference ")) {
    issue.code="alias.collision";
    issue.help="Two keys resolve to the same ID. Keep either the short name or the full ID.";
  }
  if(error.message.startsWith("Unknown output ")) issue.help="Use a name declared in this capability's outputs.";
  if(error.message.startsWith("Invalid alias ")) {
    issue.code="alias.invalid";
    issue.key=error.message.slice(14).split(":")[0].replace(/^\//,"");
    issue.help="Use a short name such as Will and a qualified target such as dusk.will.";
  }
  if(error instanceof SyntaxError && !issue.formula) {
    issue.code="json.syntax";
    const offset=/position (\d+)/.exec(error.message);
    if(offset) issue.range=[Number(offset[1]),Number(offset[1])+1];
    issue.help="Check the quotes, commas and closing brackets around this point.";
  }
  return [issue];
}

// Only index source when compilation fails. YAML's syntax tree also gives us
// key and value spans for JSON, without changing how JSON inputs are parsed.
function indexSource(source) {
  const rows=[];
  function walk(node,path,owner) {
    if(isSeq(node)) node.items.forEach((item,i)=>{
      const next=[...path,String(i)];
      if(item?.range) rows.push({owner,path:next,key:item.range,value:item.value,range:item.range,field:String(i)});
      walk(item,next,owner);
    });
    if(!isMap(node)) return;
    for(const {key,value} of node.items) {
      if(!key?.range) continue;
      const name=String(key.value);
      const declaration=/^\w+ (\S+)$/.exec(name)?.[1];
      const field=declaration ?? name;
      const next=[...path,field];
      const enclosing=declaration ?? (path.at(-1)==="definitions"?name:owner);
      rows.push({name,field,owner:enclosing,path:next,key:key.range,value:value?.value,range:value?.range});
      walk(value,next,enclosing);
    }
  }
  walk(parseDocument(source,{prettyErrors:false,stringKeys:true,resolveKnownTags:false}).contents,[]);
  return rows;
}

// Recover local spellings for diagnostics after references have been expanded.
function localSpellings(rows, id) {
  const result = [];
  for (const row of rows) {
    if (row.path.at(-2) === "aliases" && row.value === id) result.push(row.field);
    const i = row.path.lastIndexOf("using");
    if (i < 0 || typeof row.value !== "string") continue;
    const prefix = row.path[i + 1];
    const depth = row.path.length - i;
    const entry = depth === 4 ? { [row.field]: row.value } : row.value;
    try {
      const names = importsOf({ [prefix]: depth === 2 ? row.value : [entry] });
      for (const [name, target] of Object.entries(names)) if (target === id) result.push(name);
    } catch {
      // A malformed import may itself be the diagnostic.
    }
  }
  return result;
}

function locate(issue, rows, source) {
  if(issue.range) return issue.range;
  if(issue.code==="json.syntax") {
    const token=/Unexpected token '(.+?)',/.exec(issue.message)?.[1];
    if(token && source.includes(token) && source.indexOf(token)===source.lastIndexOf(token))
      return [source.indexOf(token),source.indexOf(token)+token.length];
    if(!source.trim() || issue.message.includes("end of JSON")) return [source.length,source.length+1];
    return;
  }
  const parts=issue.parts ?? [];
  const field=issue.key ?? parts.at(-1);
  const owner=issue.owner ?? (parts.includes("definitions") ? parts[parts.lastIndexOf("definitions")+1] : undefined);
  const names=new Set([owner,issue.declaration?.split(" ").at(-1)].filter(Boolean));
  if (owner) for (const name of localSpellings(rows, owner)) names.add(name);
  const local=rows.filter(row=>row.owner && names.has(row.owner));
  const pool=local.length?local:rows;
  const unique=matches=>matches.length===1?matches[0]:undefined;
  if(issue.formula) {
    const matches=pool.filter(row=>row.value===issue.formula);
    const row=unique(matches) ?? matches.find(r=>issue.path?.replace(/\[(\d+)\]/g,".$1").endsWith("."+r.path.join(".")));
    if(row?.range) {
      const [start,end]=row.range;
      const raw=source.slice(start,end);
      const offset=raw.indexOf(issue.formula);
      if(offset<0) {
        // Escaped quotes change the relationship between formula and file offsets.
        const bad=issue.formula.slice(issue.offset,issue.offset+issue.length);
        const found=raw.indexOf(bad);
        if(bad && found>=0 && raw.lastIndexOf(bad)===found) return [start+found,start+found+bad.length];
        return row.range;
      }
      const pos=start+offset+(issue.offset??0);
      return [pos,pos+(issue.length??1)];
    }
  }
  if(issue.token) {
    const tokens = new Set([issue.token]);
    for (const name of localSpellings(rows, issue.token)) tokens.add(name);
    const nonAlias = pool.filter((r) => r.path.at(-2) !== "aliases" && !r.path.includes("using"));
    const search = nonAlias.length ? nonAlias : pool;
    const matches = search.filter((r) => tokens.has(r.value) || tokens.has(r.field));
    if (matches.length) return tokens.has(matches[0].value) ? matches[0].range : matches[0].key;
    const formula = search.find(
      (r) => typeof r.value === "string" && r.value.startsWith("=") && [...tokens].some((t) => r.value.includes(t)),
    );
    if (formula?.range) {
      const text = source.slice(formula.range[0], formula.range[1]);
      const hit = [...tokens].find((t) => text.includes(t));
      const offset = hit ? text.indexOf(hit) : -1;
      if (offset >= 0) return [formula.range[0] + offset, formula.range[0] + offset + hit.length];
    }
  }
  const row=pool.find(r=>r.path.join(".")===parts.join(".")) ??
    unique(pool.filter(r=>r.field===field)) ??
    pool.find(r=>r.name===issue.declaration || names.has(r.field));
  if(!row) return;
  return issue.key || row.value===undefined ? row.key : row.range;
}

function frame(source,range) {
  const pos=Math.min(source.length,range[0]);
  const start=source.lastIndexOf("\n",pos-1)+1;
  const end=source.indexOf("\n",pos);
  const line=source.slice(0,start).split("\n").length;
  const column=pos-start+1;
  const from=Math.max(start,pos-65);
  const text=source.slice(from,Math.min(from+130,end<0?source.length:end)).replace(/\r$/,"");
  const width=Math.max(1,Math.min(range[1]-pos,text.length-(pos-from)));
  const indent=text.slice(0,pos-from).replace(/[^\t]/gu," ");
  const prefix=from>start?"…":"";
  return {line,column,excerpt:prefix+text,marker:" ".repeat(prefix.length)+indent+"^".repeat(width)};
}

function render(issue) {
  const {file,line,column,excerpt,marker,code,message,help,path,note}=issue;
  const lines=["error["+code+"]: "+message];
  if(line) {
    const gap=" ".repeat(String(line).length);
    lines.push("  --> "+file+":"+line+":"+column, gap+" |",line+" | "+excerpt,gap+" | "+marker);
  } else if(file) lines.push("  --> "+file);
  if(path) lines.push("  in "+path);
  if(issue.related) {
    const other=issue.related;
    lines.push("  note: "+other.label+" at "+file+":"+other.line+":"+other.column,
      other.line+" | "+other.excerpt," ".repeat(String(other.line).length)+" | "+other.marker);
  }
  if(note) lines.push("  note: "+note);
  if(help) lines.push("  help: "+help);
  return lines.join("\n");
}

export function withSource(source, file, compile) {
  try {return compile();}
  catch(error) {
    if(error instanceof CompilationError && error.formatted) throw error;
    const issues=issuesOf(error);
    let rows=[];
    if(issues.some(issue=>!issue.range || issue.code==="DUPLICATE_KEY")) {
      try {rows=indexSource(source);} catch { /* Malformed source may have no usable syntax tree. */ }
    }
    const diagnostics=issues.slice(0,10).map(issue=>{
      let range=locate(issue,rows,source);
      let related;
      if(issue.code==="DUPLICATE_KEY" && range) {
        const second=rows.find(r=>r.key[0]===range[0]);
        if(second) {
          range=second.key;
          const first=rows.find(r=>r.key[0]<range[0] && JSON.stringify(r.path)===JSON.stringify(second.path));
          issue.message='Map keys must be unique. "'+second.name+'" is defined twice.';
          issue.help="Keep one definition for this key.";
          if(first) related={label:"First defined here",...frame(source,first.key)};
        }
      } else if(issue.code==="reference.kind") {
        const target=rows.find(r=>r.field===issue.token && (r.path.at(-2)==="definitions" || r.name!==r.field));
        if(target) related={label:"Defined here",...frame(source,target.key)};
      } else if(issue.code==="definition.duplicateId") {
        const matches=rows.filter(r=>r.field===issue.token && (r.path.at(-2)==="definitions" || r.name!==r.field));
        if(matches.length>=2) {
          range=matches[1].key;
          related={label:"First defined here",...frame(source,matches[0].key)};
        }
        issue.help="Give each definition a unique ID.";
      }
      return {...issue,file:file??"<input>",related,...(range && frame(source,range))};
    });
    const more=issues.length-diagnostics.length;
    const formatted=diagnostics.map(render).join("\n\n")+(more?"\n\n"+more+" more errors. Fix these first.":"");
    const result=new CompilationError(diagnostics,formatted);
    result.formatted=true;
    throw result;
  }
}

// AJV reports all alternative branches of a union. A known discriminator
// rules out the other branches, even when the chosen branch contains mistakes.
export function schemaIssues(errors) {
  const sample=errors.slice(0,500);
  const excluded=sample.filter(e=>e.keyword==="const" && e.instancePath.endsWith("/kind") && e.schemaPath.includes("/oneOf/"))
    .map(e=>[e.instancePath.slice(0,-5),e.schemaPath.split("/properties/kind/")[0]+"/"]);
  const rejectedDiscriminators=new Map();
  const unknownKinds=new Map();
  for(const e of sample) {
    if(e.keyword!=="oneOf" || !Array.isArray(e.schema)) continue;
    const at=e.instancePath;
    if(!e.data || typeof e.data!=="object" || Array.isArray(e.data) || !Object.hasOwn(e.data,"kind")) continue;
    const mismatched=sample.filter(x=>x.keyword==="const" && x.instancePath===at+"/kind");
    const allowed=[...new Set(mismatched.map(m=>m.params.allowedValue))];
    if(!allowed.length) continue;
    if(allowed.length===e.schema.length) unknownKinds.set(at,{value:e.data.kind,allowed});
    else rejectedDiscriminators.set(at,new Set(allowed));
  }
  const issues=[];
  const seen=new Set();
  for(const [at,{value,allowed}] of unknownKinds) {
    const parts=[...at.split("/").slice(1).map(k=>k.replaceAll("~1","/").replaceAll("~0","~")),"kind"];
    issues.push({
      code:"schema.kind",
      parts,
      key:"kind",
      path:parts.join("."),
      message:"Invalid Rolemodel document. Unknown kind "+JSON.stringify(value)+".",
      help:suggestion(value,allowed) ?? "Choose from "+allowed.join(", ")+".",
    });
  }
  for(const error of sample) {
    const {instancePath,keyword,params,parentSchema,data}=error;
    if([...unknownKinds.keys()].some(at=>instancePath===at || instancePath.startsWith(at+"/"))) continue;
    if(excluded.some(([at,branch])=> (instancePath===at || instancePath.startsWith(at+"/")) && error.schemaPath.startsWith(branch))) continue;
    if(keyword==="const" && instancePath.endsWith("/kind") && rejectedDiscriminators.has(instancePath.slice(0,-5))) continue;
    if(rejectedDiscriminators.get(instancePath)?.has(parentSchema?.properties?.kind?.const)) continue;
    if(["if","anyOf","oneOf","propertyNames"].includes(keyword)) continue;
    const parts=instancePath.split("/").slice(1).map(k=>k.replaceAll("~1","/").replaceAll("~0","~"));
    const key=params.unevaluatedProperty ?? params.additionalProperty ?? error.propertyName;
    const name=key ?? parts.at(-1) ?? "document";
    const id=JSON.stringify([instancePath,key,params.missingProperty]);
    if(seen.has(id)) continue;
    seen.add(id);
    let message='"'+name+'" '+error.message+'.',help;
    if(params.unevaluatedProperty !== undefined || params.additionalProperty !== undefined) {
      message='Unknown field "'+key+'".';
      help=suggestion(key,Object.keys(parentSchema.properties??{})) ?? "Remove this field or move it to the correct section.";
    } else if(keyword==="required") {
      message='Missing "'+params.missingProperty+'" in "'+name+'".';
      const typo=suggestion(params.missingProperty,Object.keys(data??{}));
      help=typo ? 'Check the spelling of "' + params.missingProperty + '".' : 'Add "'+params.missingProperty+'" to this section.';
    } else if(keyword==="type") {
      message='"'+name+'" needs '+params.type+' data. Found '+(data===null?"null":Array.isArray(data)?"a list":typeof data)+".";
    } else if(keyword==="enum") {
      message='Unknown '+name+' '+JSON.stringify(data)+'.';
      help=suggestion(data,params.allowedValues) ?? "Choose from "+params.allowedValues.slice(0,12).join(", ")+".";
    } else if(keyword==="const") {
      message='"'+name+'" must be '+JSON.stringify(params.allowedValue)+".";
    } else if(keyword==="pattern") {
      message='Invalid '+name+' '+JSON.stringify(data)+'.';
      if(error.schemaPath.includes("identifier") || params.pattern.includes("[._-]"))
        help="Use a qualified ID such as example.strength, or import a short name with using.";
    }
    issues.push({code:"schema."+keyword,parts,key,path:[...parts,...(key?[key]:[])].join("."),message:"Invalid Rolemodel document. "+message,help});
    if(issues.length>=50) break;
  }
  return issues.length?issues:[{code:"schema.invalid",message:"Invalid Rolemodel document. "+errors[0].message, path:errors[0].instancePath}];
}
