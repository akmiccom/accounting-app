"use client";
import Link from "next/link";
import {useState} from "react";
type Row={id:string;voucher_no:string;entry_date:string;description:string;amount:string;receipt_count:number};
type Check={id:string;voucher_no:string;entry_date:string;description:string;amount:string;
  fingerprint:string;receipt_count:number;errors:string[];warnings:string[]};
type Preview={ok:boolean;checks:Check[];count:number;total:number;warningCount:number};
const yen=(n:number|string)=>Number(n).toLocaleString("ja-JP",{maximumFractionDigits:2})+"円";

export default function BulkPostReview({rows}: {rows:Row[]}){
  const [selected,setSelected]=useState<string[]>([]);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [ack,setAck]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [complete,setComplete]=useState<{posted:number;total:number;batchId:string}|null>(null);
  const ids=new Set(selected);
  const chosen=rows.filter(r=>ids.has(r.id));
  const checkMap=new Map(preview?.checks.map(c=>[c.id,c])||[]);
  function toggle(id:string,checked:boolean){
    if(complete)return;
    setPreview(null);setAck(false);setError("");
    setSelected(old=>checked?(old.length>=50?old:[...old,id]):old.filter(x=>x!==id));
  }
  async function api(action:"preview"|"post"){
    if(busy||complete||selected.length===0)return;
    if(action==="post"&&(!preview?.ok||!ack))return;
    const checked=action==="post"?preview:null;
    if(action==="post"&&!window.confirm(
      `${checked!.count}件、合計${yen(checked!.total)}の仕訳を確定します。確定後は直接編集できません。実行しますか？`
    ))return;
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/journals/bulk-post",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,ids:selected,
          snapshots:checked?.checks.map(c=>({id:c.id,fingerprint:c.fingerprint})),
          acknowledged:action==="post"&&ack})
      });
      const data=await response.json() as {
        ok?:boolean;error?:string;checks?:Check[];count?:number;
        total?:number;warningCount?:number;posted?:number;batchId?:string;
        details?:Check[]
      };
      if(action==="preview"){
        if(!data.checks)throw new Error(data.error||"検証結果が取得できません");
        setPreview({ok:Boolean(data.ok),checks:data.checks,count:data.count||0,
          total:data.total||0,warningCount:data.warningCount||0});
        setAck(false);
      }else if(response.ok&&data.ok&&data.posted&&data.batchId){
        setComplete({posted:data.posted,total:data.total||0,batchId:data.batchId});
        setSelected([]);setPreview(null);
      }else{
        if(data.details)setPreview({ok:false,checks:data.details,count:data.details.length,
          total:data.details.reduce((n,c)=>n+Number(c.amount),0),
          warningCount:data.details.filter(c=>c.warnings.length>0).length});
        throw new Error(data.error||"確定処理を完了できませんでした");
      }
    }catch(e){setError(e instanceof Error?e.message:"通信エラー");}
    finally{setBusy(false);}
  }
  return <section className="bulk-post">
    <div className="bulk-post-toolbar">
      <strong>{selected.length}件選択中（上限50件）／{yen(chosen.reduce((a,r)=>a+Number(r.amount),0))}</strong>
      <button type="button" disabled={busy||!!complete||!selected.length}
        onClick={()=>api("preview")}>選択した仕訳を事前検証</button>
      <button type="button" disabled={busy||!!complete||!selected.length}
        onClick={()=>{setSelected([]);setPreview(null);setAck(false);setError("");}}>選択解除</button>
    </div>
    <div className="table-wrap bulk-post-table-wrap">
      <table className="bulk-post-table">
        <thead><tr><th>確認</th><th>日付</th><th>摘要・伝票番号</th><th className="num">金額</th><th>証憑</th><th>事前検証</th></tr></thead>
        <tbody>{rows.map(row=>{
          const check=checkMap.get(row.id);
          return <tr key={row.id}>
            <td><input type="checkbox" aria-label={`伝票 ${row.voucher_no} を選択`}
              checked={ids.has(row.id)} disabled={busy||!!complete||(!ids.has(row.id)&&selected.length>=50)}
              onChange={e=>toggle(row.id,e.target.checked)}/></td>
            <td>{row.entry_date}</td>
            <td><Link href={`/journals/review/${row.id}`}>{row.description||"（摘要なし）"}</Link>
              <div className="bulk-post-muted" title={row.voucher_no}>{row.voucher_no}</div>
            </td>
            <td className="num">{yen(row.amount)}</td>
            <td>{row.receipt_count}件</td>
            <td>{!check?"未検証":check.errors.length?
              <span className="bulk-post-error">{check.errors.join("／")}</span>:
              check.warnings.length?<span className="bulk-post-warning">要確認：{check.warnings.join("／")}</span>:
              <span className="bulk-post-ok">検証OK</span>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {!rows.length&&<p>現在、確定対象となる下書き仕訳はありません。</p>}
    {preview&&<section className="bulk-post-confirm">
      <h2>事前検証結果</h2>
      <p>対象 {preview.count}件 ／ 借方合計 {yen(preview.total)} ／
        エラー {preview.checks.filter(c=>c.errors.length>0).length}件 ／
        警告 {preview.warningCount}件</p>
      {preview.ok?<p>借貸一致・会計年度・勘定科目・補助科目・仕訳状態は検証済みです。税区分と取引の妥当性は人が確認してください。</p>:
        <p role="alert" className="bulk-post-error">検証に失敗した仕訳があります。確定できません。</p>}
      {preview.ok&&<>
        <label className="bulk-post-ack">
          <input type="checkbox" checked={ack} disabled={busy||!!complete} onChange={e=>setAck(e.target.checked)}/>
          選択した仕訳の内容・税区分・必要な証憑を確認し、警告内容を了承しました。
        </label>
        <button type="button" disabled={busy||!!complete||!ack} onClick={()=>api("post")}>
          {busy?"処理中…":`${preview.count}件を一括確定`}
        </button>
      </>}
    </section>}
    {error&&<p role="alert" className="bulk-post-error">{error}</p>}
    {complete&&<div role="status" className="bulk-post-confirm">
      <strong>{complete.posted}件を確定しました（{yen(complete.total)}）。</strong>
      <p>処理ID：<code>{complete.batchId}</code></p>
      <Link href="/journals?status=posted">確定済み仕訳帳を開く</Link>
    </div>}
  </section>;
}
