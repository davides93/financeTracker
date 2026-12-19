import type { Ledger } from './ledgerVault'

export function demoVault() {
  const month = new Date().toLocaleDateString('sv-SE').slice(0,7)
  const rows: [string, string, number][] = [
    ['Casa','Affitto',72000],['Alimentari','Mercato',7245],['Trasporti','Abbonamento',3900],
    ['Alimentari','Supermercato',8350],['Tempo libero','Concerto',4850],['Casa','Energia',7950]
  ]
  const ledger: Ledger = {
    accounts: [{id:'demo',name:'Conto personale',provider:'Altro',opening:320000}],
    spaces: [], monthlyLimits: {[month]:145000},
    movements: rows.map(([category,label,cents],i) => ({
      id:String(i),account:'demo',kind:'expense',cents:-cents,label,category,date:month+'-01'
    }))
  }
  return {ledger,save: async () => {}}
}
