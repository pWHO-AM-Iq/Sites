import {expect,test} from '@playwright/test';

test('dedicated indicator worker returns the same causal series as the synchronous calculation',async({page})=>{
  await page.goto('/?provider=fixture');
  const same=await page.evaluate(async()=>{
    const url='/src/engines/indicators.ts';
    const engine=await import(/* @vite-ignore */url);
    const bars=Array.from({length:5000},(_,i)=>{const c=100+Math.sin(i/8);
      return {t:60*i,end:60*(i+1),o:c-.3,h:c+1,l:c-1,c};});
    const settings=['EMA','RSI','MACD'].map(k=>engine.defaultIndicator(k,k));
    const worker=new Worker('/src/workers/indicators.ts',{type:'module'});
    try{
      const value=await new Promise<unknown>((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));worker.postMessage({bars,settings});
      });
      return JSON.stringify(value)===JSON.stringify(engine.calculateIndicators(bars,settings));
    }finally{worker.terminate();}
  });
  expect(same).toBe(true);
});
