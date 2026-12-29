import { strict as assert } from 'node:assert';
import { Scene, speechKey, validateScene, verifyOutput } from './tutorial-scenes';

const initial: Scene[] = ['One', 'Two', 'Three'].map((script,i) => ({
  script, id:String(i), visualRef:'asset:visual', sourceRefs:['source:event'], startMs:0, endMs:1000,
  voice:{provider:'local',model:'speech',version:'1',delivery:'clear',voice:'speaker',consent:true},
}));
initial.forEach(validateScene);
const revised = initial.map((s,i) => i === 1 ? {...s,script:'A longer sentence.'} : s);
assert.deepEqual(initial.map((s,i) => speechKey('en',s) === speechKey('en',revised[i])),[true,false,true]);
assert.throws(() => validateScene({...initial[0],voice:undefined,audioRef:'asset:audio'}));
const manifest = {durationMs:3000,speechMs:[900,900,900],audible:true,captions:3};
const file = {buffer:Buffer.from('V_VP9'),mimetype:'video/webm'} as Express.Multer.File;
assert.throws(() => verifyOutput(file,'webm',initial,manifest));
file.buffer = Buffer.from('V_VP9 A_OPUS');
assert.throws(() => verifyOutput(file,'webm',initial,{...manifest,audible:false}));
assert.throws(() => verifyOutput(file,'webm',initial,{...manifest,captions:0}));
verifyOutput(file,'webm',initial,manifest);
