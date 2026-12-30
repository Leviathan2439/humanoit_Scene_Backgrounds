import {unzipSync} from 'fflate'
import {backgroundLimit,backgroundSlot,backgroundKind,checkedBackgroundAsset} from '../studio/background-settings.js'

const limit=256e6
export const projectArchiveLimit=limit+backgroundLimit
// The added allowance is exclusively for one declared, validated panorama.
// Inspect the bounded manifest before inflating other ZIP members.
export function projectArchiveBudget(bytes){
  if(bytes.byteLength>projectArchiveLimit)throw Error('The project exceeds the supported archive size.')
  const manifest=unzipSync(bytes,{filter:f=>f.name==='project.json'&&f.originalSize<=2700000})['project.json']
  if(!manifest)throw Error('The ZIP has no valid Humanoit project manifest.')
  const doc=JSON.parse(new TextDecoder().decode(manifest))
  const scene=doc.attachments?.[backgroundSlot]
  const asset=scene&&checkedBackgroundAsset(scene)
  const panorama=asset&&backgroundKind(asset.format)==='panorama'?asset:null
  if(bytes.byteLength>limit+(panorama?.size??0))throw Error('The project exceeds its archive budget.')
  let total=0,seenPanorama=false
  return ({name,originalSize})=>{
    if(panorama&&name==='assets/'+panorama.id){
      if(originalSize!==panorama.size)throw Error('The panorama attachment size does not match its manifest.')
      if(seenPanorama)throw Error('Duplicate panorama attachment.')
      seenPanorama=true
      return
    }
    total+=originalSize
    if(total>350e6)throw Error('This archive exceeds the local project budget.')
  }
}
const extensions=/\.(humanoit|ultrahuman|forma)$/i
const problem=(status,message)=>Object.assign(Error(message),{status})
const conflict=()=>problem(409,'The project changed on disk. Reopen it or save a copy with a different name.')
function filename(file,suffix){
  return typeof file==='string'&&suffix.test(file)&&file.trim()===file&&!file.startsWith('.')&&
    !/[\x00-\x1f\x7f<>:"/\\|?*]/.test(file)&&new TextEncoder().encode(file).length<=255&&
    !/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(file)
}
const valid=file=>filename(file,extensions)
export const validAsset=file=>filename(file,/\.(glb|obj)$/i)
export function validateGlb(file,bytes){
  if(!validAsset(file)||!file.endsWith('.glb')||!(bytes instanceof Uint8Array)||bytes.byteLength<20)
    throw problem(400,'Choose a valid GLB export.')
  if(bytes.byteLength>limit)throw problem(413,'GLB exceeds the 256 MB limit. Reduce texture size.')
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  if(data.getUint32(0,true)!==0x46546c67||data.getUint32(4,true)!==2||
    data.getUint32(8,true)!==bytes.byteLength||data.getUint32(12,true)>bytes.byteLength-20||
    data.getUint32(16,true)!==0x4e4f534a)throw problem(400,'Incomplete GLB export.')
}

function thumbnail(bytes){
  const jpg=bytes['thumbnail.jpg']
  if(jpg&&(jpg.length>512000||jpg[0]!==255||jpg[1]!==216))throw problem(400,'Invalid project thumbnail.')
  return jpg
}

// A failed or incomplete transfer must never replace a working project.
// Match the archive budgets and attachment checks in src/app/storage.js.
async function validate(bytes,digest){
  try{
    const limits={'project.json':2.7e6,'faces.json':48e6,'wardrobe.json':32e6,'lips.json':25e6,'thumbnail.jpg':512000}
    const budget=projectArchiveBudget(bytes)
    const seen=new Set()
    const files=unzipSync(bytes,{filter:({name,originalSize})=>{
      budget({name,originalSize})
      if(seen.has(name)||seen.size>=256)throw Error()
      seen.add(name)
      if(Object.hasOwn(limits,name)){
        if(originalSize>limits[name])throw Error()
      }else if(!/^assets\/[0-9a-f]{64}$/.test(name))throw Error()
      return true
    }})
    const doc=JSON.parse(new TextDecoder().decode(files['project.json']))
    if(!doc.preset&&!doc.targets)throw Error()
    for(const [file,key] of [['faces.json','faceLibraryHash'],['lips.json','lipLibraryHash'],['wardrobe.json','wardrobeHash']]){
      if((files[file]||doc[key]!==undefined)&&await digest(files[file])!==doc[key])throw Error()
    }
    for(const {id} of Object.values(doc.attachments||{})){
      if(!/^[0-9a-f]{64}$/.test(id)||await digest(files['assets/'+id])!==id)throw Error()
    }
    return !!thumbnail(files)
  }catch{throw problem(400,'The project bundle is incomplete or invalid. Nothing was saved.')}
}

export {valid,validate,thumbnail,limit,extensions,problem,conflict}
