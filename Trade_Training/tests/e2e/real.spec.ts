import {expect,test} from '@playwright/test';
import { finishReplay, freezeReplayClock } from './replay-clock';

test.describe('local historical sources',()=>{
  test.skip(process.env.TRADE_REAL_DATA!=='1','Requires the private read-only market catalog and local static sample.');
  test('real exercise retains its decision through sixteen chart frames and locks the operator free horizon',async({page})=>{
    test.setTimeout(150000);
    await page.goto('/?provider=local&plan=paid');
    const work=page.getByTestId('workbench');
    await expect(work).toHaveAttribute('data-ready','true');
    const question=await work.getAttribute('data-question');
    const cutoff=await work.getAttribute('data-cutoff');
    for(const frame of ['M1','M3','M5','M10','M15','M30','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1']){
      await page.getByTestId('display-more').selectOption(frame);
      await expect(work).toHaveAttribute('data-frame',frame);
      await expect(work).toHaveAttribute('data-question',question!);
      await expect(work).toHaveAttribute('data-cutoff',cutoff!);
      // Some early-history higher frames legitimately contain fewer completed bars.
      await expect(page.getByTestId('training-chart')).toHaveAttribute('data-dates-hidden','true');
      await expect.poll(async()=>await work.getAttribute('data-ready')==='true'||await page.getByText('この期間に表示できる足がありません。').isVisible()).toBe(true);
    }
    await page.getByTestId('display-M5').click();
    await page.getByTestId('mode-position').click();
    await page.getByTestId('confirm-change').click();
    await expect(work).toHaveAttribute('data-phase','decision');
    const id=await work.getAttribute('data-question');
    await expect(page.getByTestId('input-max-bars')).toHaveCount(0);
    await expect(page.getByTestId('fixed-position-horizon')).toContainText('100');
    const orderAt=await work.getAttribute('data-cutoff');
    await freezeReplayClock(page);
    await page.getByTestId('confirm-position').click();
    await expect(work).toHaveAttribute('data-phase','replay');
    await expect(work).toHaveAttribute('data-playback','normal');
    await expect(work).toHaveAttribute('data-cutoff',orderAt!);
    await expect(page.getByTestId('position-bars-progress')).toHaveText('0 / 100');
    await finishReplay(page);
    await expect(page.getByTestId('grade')).toBeVisible();
    await expect(work).toHaveAttribute('data-question',id!);
  });
  test('production static build serves a complete real exercise without the development API',async({page})=>{
    const localApiRequests:string[]=[];
    await page.route('**/api/**',route=>{localApiRequests.push(route.request().url());return route.abort();});
    await page.goto('http://127.0.0.1:4173/');
    const work=page.getByTestId('workbench');
    await expect(work).toHaveAttribute('data-ready','true');
    await page.getByTestId('display-H1').click();
    await expect(work).toHaveAttribute('data-ready','true');
    await page.getByTestId('answer-STAY').click();
    await finishReplay(page);
    await expect(page.getByTestId('grade')).toContainText('見送り');
    expect(localApiRequests).toEqual([]);
  });
});
