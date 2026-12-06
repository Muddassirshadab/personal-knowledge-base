import assert from "node:assert/strict";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {GRAPH_INTERACTION_JS} from "../../integrations/cloudflare/graph-interaction";

class ElementFixture {
  style:Record<string,string>={};
  attributes=new Map<string,string>();
  listeners=new Map<string,(e:Record<string,unknown>)=>void>();
  children:ElementFixture[]=[];
  siblings:ElementFixture[]=[];
  captured:number[]=[];
  textContent="";
  setAttribute(name:string,value:string){this.attributes.set(name,value);}
  getAttribute(name:string){return this.attributes.get(name);}
  addEventListener(name:string,cb:(e:Record<string,unknown>)=>void){this.listeners.set(name,cb);}
  append(child:ElementFixture){this.children.push(child);}
  before(...nodes:ElementFixture[]){this.siblings.push(...nodes);}
  setPointerCapture(id:number){this.captured.push(id);}
  dispatch(type:string,props:Record<string,unknown>={}){
    let prevented=false,stopped=false;
    this.listeners.get(type)?.({target:this,preventDefault(){prevented=true;},stopPropagation(){stopped=true;},...props});
    return {prevented,stopped};
  }
}
function rig(initial=100, supportsPointerEvents=true){
  const canvas=new ElementFixture();
  const svg=Object.assign(new ElementFixture(),{
    viewBox:{},
    getScreenCTM:()=>({inverse:()=>({})}),
    createSVGPoint:()=>({x:0,y:0,matrixTransform(){const [x,y,w,h]=box();return{x:x+this.x*w/700,y:y+this.y*h/420};}}),
  });
  svg.setAttribute("viewBox","0 0 700 420");
  svg.style.width=initial+"%";
  const box=()=>svg.getAttribute("viewBox")!.split(" ").map(Number);
  Object.assign(canvas,{querySelector:(s:string)=>s==="svg.note-svg"?svg:null});
  runInNewContext(GRAPH_INTERACTION_JS,{
    document:{querySelectorAll:()=>[canvas],createElement:()=>new ElementFixture()},
    window:supportsPointerEvents?{PointerEvent:function(){}}:{},
    setTimeout(fn:()=>void){fn();},
    clearTimeout(){},
  });
  const pointer=(type:string,id:number,x:number,y:number,pointerType="mouse")=>
    canvas.dispatch(type,{pointerId:id,clientX:x,clientY:y,pointerType,button:0});
  return {canvas,svg,box,pointer,controls:canvas.siblings[0]?.children??[]};
}
test("graph zoom controls and keyboard pan retain normal wheel and link input",()=>{
  const {canvas,box,controls}=rig(140);
  assert.ok(Math.abs(box()[2]-500)<1e-9);
  assert.equal(controls[3].textContent,"140%");
  assert.equal(canvas.dispatch("keydown",{key:"ArrowRight"}).prevented,true);
  assert.ok(Math.abs(box()[0]-150)<1e-9);
  assert.equal(canvas.dispatch("keydown",{key:"Enter",target:new ElementFixture()}).prevented,false);
  assert.equal(canvas.dispatch("wheel",{deltaY:-200}).prevented,false);
  assert.equal(canvas.dispatch("wheel",{deltaY:-200,ctrlKey:true,clientX:350,clientY:210}).prevented,true);
  assert.ok(box()[2]<500);
  for(let i=0;i<20;i++)controls[0].dispatch("click");
  assert.equal(box()[2],175);
  controls[2].dispatch("click");
  assert.deepEqual(box(),[0,0,700,420]);
});
test("drag prevents opening a note accidentally, while normal clicks still work",()=>{
  const {canvas,pointer,box}=rig();
  pointer("pointerdown",1,100,100);
  pointer("pointermove",1,104,102);
  pointer("pointerup",1,104,102);
  assert.equal(canvas.dispatch("click",{detail:1}).prevented,false);
  pointer("pointerdown",2,100,100);
  pointer("pointermove",2,150,130);
  pointer("pointerup",2,150,130);
  assert.deepEqual(box(),[-50,-30,700,420]);
  assert.deepEqual(canvas.captured,[2]);
  assert.deepEqual(canvas.dispatch("click",{detail:1}),{prevented:true,stopped:true});
  assert.equal(canvas.dispatch("click",{detail:0}).prevented,false);
});
test("touch pinch zooms and browsers without pointer events keep the fallback",()=>{
  const {canvas,pointer,box}=rig();
  assert.equal(canvas.style.touchAction,"none");
  pointer("pointerdown",1,100,100,"touch");
  pointer("pointerdown",2,200,100,"touch");
  pointer("pointermove",2,300,100,"touch");
  assert.equal(box()[2],350);
  pointer("pointercancel",1,100,100,"touch");
  pointer("pointerup",2,300,100,"touch");
  assert.equal(canvas.style.cursor,"grab");
  const fallback=rig(140,false);
  assert.equal(fallback.canvas.siblings.length,0);
  assert.equal(fallback.svg.style.width,"140%");
});
