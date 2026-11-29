import { describe, it, expect } from 'vitest';
import { trainingAccess } from '../../src/app/subscription';
import { Advertising } from '../../src/components/Advertising';

describe('optional advertising',()=>{
  it('leaves both training modes available to either membership',()=>{
    expect(trainingAccess('free').modes).toEqual(trainingAccess('paid').modes);
    expect(Advertising({access:trainingAccess('free')})).toBeNull();
    expect(Advertising({access:trainingAccess('paid'),render:()=>'placement'})).toBeNull();
    expect(Advertising({access:trainingAccess('free'),render:()=>'placement'})).toBe('placement');
  });
});
