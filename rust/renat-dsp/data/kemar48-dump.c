#include <stdio.h>
#include "../include/mit_hrtf_lib.h"
int main(){
  FILE* f=fopen("/tmp/kemar48.bin","wb"); int count=0; short L[140],R[140];
  const int els[]={-40,-30,-20,-10,0,10,20,30,40,50,60,70,80,90}; const int npos[]={29,31,37,37,37,37,37,31,29,23,19,13,7,1};
  for(int e=0;e<14;e++){ float inc = npos[e]>1 ? (els[e]==50?176.f:180.f)/(npos[e]-1) : 0;
    for(int side=-1; side<=1; side+=2) for(int i=0;i<npos[e];i++){
      if(side<0 && (i==0 || (inc>0 && i*inc>=179.9))) continue;   // 0 and 180 once
      float want = side*i*inc; int az = (int)(want + (side>0?0.5f:-0.5f)), el=els[e];
      if(!mit_hrtf_get(&az,&el,48000,0,L,R)) continue;
      float fe=els[e], fa=want;  /* stored: positive = to the right (checked: +90 is louder in the right ear) */ fwrite(&fe,4,1,f); fwrite(&fa,4,1,f); fwrite(L,2,140,f); fwrite(R,2,140,f); count++; } }
  fclose(f); printf("%d\n",count); }
