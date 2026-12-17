import React, { useState, useEffect } from 'react';
import {
  CheckSquare, Calendar, FileText, ArrowUpRight,
  TrendingUp, TrendingDown, Plus, Mic, Brain,
  ChevronRight, Wallet, X, Edit3, Trash2, CheckCircle2,
  CreditCard, ArrowDownRight, Paperclip
} from 'lucide-react';

const API = import.meta.env.VITE_API_URL || '';

export default function CommandCenterView({
  meetings = [],
  onNavigate,
  onStartRecording,
  onNewNote,
  onOpenAssistant
}) {
  const [financeSummary, setFinanceSummary] = useState({
    balance: 0,
    monthIncome: 0,
    monthExpense: 0,
    budgetLimit: 20000.00,
    accounts: [],
    recentTransactions: []
  });

  const [showAddTxModal, setShowAddTxModal] = useState(false);
  const [newTx, setNewTx] = useState({
    accountId: '',
    type: 'gasto',
    category: 'Varios',
    note: '',
    amount: '',
    currency: 'CRC',
    date: new Date().toISOString().slice(0, 10),
    isSinpe: false,
    sinpeContact: '',
    sinpePhone: '',
    sinpeDetail: ''
  });

  const fetchFinance = async () => {
    try {
      const res = await fetch(`${API}/api/finance/summary`);
      if (res.ok) {
        const data = await res.json();
        setFinanceSummary(data);
        if (!newTx.accountId && data.accounts?.length > 0) {
          const deb = data.accounts.find(a => a.type === 'debito') || data.accounts[0];
          setNewTx(prev => ({ ...prev, accountId: deb.id }));
        }
      }
    } catch (err) {
      console.warn('[Finance Load Warn]', err);
    }
  };

  const handleOpenAddTxModal = (defaultType = 'gasto', isSinpe = false) => {
    const defaultAcc = financeSummary.accounts?.find(a => a.type === 'debito') || financeSummary.accounts?.[0];
    setNewTx({
      accountId: defaultAcc?.id || '',
      type: defaultType,
      category: isSinpe 
        ? (defaultType === 'ingreso' ? 'Transferencias Recibidas' : 'Varios')
        : (defaultType === 'ingreso' ? 'Honorarios Profesionales' : 'Gasolina y Transporte'),
      note: '',
      amount: '',
      currency: 'CRC',
      date: new Date().toISOString().slice(0, 10),
      isSinpe: isSinpe,
      sinpeContact: '',
      sinpePhone: '',
      sinpeDetail: ''
    });
    setShowAddTxModal(true);
  };

  const handleOpenSinpeModal = (defaultType = 'gasto') => {
    handleOpenAddTxModal(defaultType, true);
  };

  const handleSaveTx = async (e) => {
    e.preventDefault();
    const amountVal = parseFloat(newTx.amount);
    if (!amountVal || isNaN(amountVal)) return;

    let finalNote = newTx.note.trim();
    if (newTx.isSinpe) {
      const contactInfo = [newTx.sinpeContact, newTx.sinpePhone].filter(Boolean).join(' - ');
      const prefix = newTx.type === 'ingreso' ? 'SINPE Recibido' : 'SINPE Enviado';
      const who = contactInfo ? ` (${contactInfo})` : '';
      const detail = newTx.sinpeDetail ? newTx.sinpeDetail.trim() : (finalNote || 'Transferencia SINPE');
      finalNote = `${prefix}${who}: ${detail}`;
    }

    try {
      const res = await fetch(`${API}/api/finance/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...newTx,
          amount: amountVal,
          note: finalNote,
          merchant: newTx.sinpeContact || '',
          source: newTx.isSinpe ? 'sinpe_manual' : 'manual'
        })
      });
      if (res.ok) {
        setShowAddTxModal(false);
        const defaultAcc = financeSummary.accounts?.find(a => a.type === 'debito') || financeSummary.accounts?.[0];
        setNewTx({
          accountId: defaultAcc?.id || '',
          type: 'gasto',
          category: 'Varios',
          note: '',
          amount: '',
          currency: 'CRC',
          date: new Date().toISOString().slice(0, 10),
          isSinpe: false,
          sinpeContact: '',
          sinpePhone: '',
          sinpeDetail: ''
        });
        fetchFinance();
      }
    } catch (err) {
      console.error('[Add Tx Error]', err);
    }
  };

  const handleDeleteTx = async (id) => {
    if (!confirm('¿Confirma eliminar este movimiento?')) return;
    try {
      const res = await fetch(`${API}/api/finance/transactions/${id}`, { method: 'DELETE' });
      if (res.ok) fetchFinance();
    } catch (_) {}
  };

  const [tasks, setTasks] = useState([]);
  const [taskFilter, setTaskFilter] = useState('pending'); // 'pending' | 'high' | 'all'
  const [showMoreTasks, setShowMoreTasks] = useState(false);
  const [showAddTaskModal, setShowAddTaskModal] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState('medium');
  const [newTaskDueDate, setNewTaskDueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newTaskNotes, setNewTaskNotes] = useState('');

  const fetchTasks = async () => {
    try {
      const res = await fetch(`${API}/api/tasks`);
      if (res.ok) {
        const data = await res.json();
        setTasks(data);
      }
    } catch (_) {}
  };

  useEffect(() => {
    fetchFinance();
    fetchTasks();
  }, []);

  const toggleTask = async (e, id) => {
    if (e && e.stopPropagation) e.stopPropagation();
    setTasks(prev => prev.map(t => t.id === id ? { ...t, status: t.status === 'completed' ? 'pending' : 'completed' } : t));
    try {
      await fetch(`${API}/api/tasks/${id}/toggle`, { method: 'PATCH' });
      fetchTasks();
    } catch (_) {}
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    try {
      const res = await fetch(`${API}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTaskTitle.trim(),
          priority: newTaskPriority,
          dueDate: newTaskDueDate ? new Date(newTaskDueDate).toISOString() : new Date().toISOString(),
          notes: newTaskNotes.trim()
        })
      });
      if (res.ok) {
        setNewTaskTitle('');
        setNewTaskNotes('');
        setShowAddTaskModal(false);
        fetchTasks();
      }
    } catch (_) {}
  };

  const handleUpdateTask = async (e) => {
    e.preventDefault();
    if (!editingTask || !editingTask.title?.trim()) return;
    try {
      const res = await fetch(`${API}/api/tasks/${editingTask.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: editingTask.title.trim(),
          priority: editingTask.priority,
          dueDate: editingTask.dueDate ? new Date(editingTask.dueDate).toISOString() : null,
          notes: (editingTask.notes || '').trim(),
          status: editingTask.status
        })
      });
      if (res.ok) {
        setEditingTask(null);
        fetchTasks();
      }
    } catch (_) {}
  };

  const handleDeleteTask = async (id) => {
    if (!id) return;
    try {
      const res = await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setEditingTask(null);
        fetchTasks();
      }
    } catch (_) {}
  };

  const isTaskDone = (t) => t?.status === 'completed' || Boolean(t?.done);
  const pendingTasks = tasks.filter(t => !isTaskDone(t));
  const highPriorityCount = pendingTasks.filter(t => t.priority === 'high').length;
  const pendingActionsCount = meetings.reduce(
    (acc, m) => acc + (m.actionItems?.filter(a => !a.completed && !a.done)?.length || 0),
    0
  );

  const liquidCRC = Number(financeSummary.liquidBalanceCRC ?? financeSummary.balanceCRC ?? financeSummary.balance ?? 0);
  const balanceUSD = Number(financeSummary.balanceUSD || 0);
  const monthExpense = Number(financeSummary.monthExpense || 0);
  const monthIncome = Number(financeSummary.monthIncome || 0);
  const hasBudget = Number(financeSummary.budgetLimit) > 0;
  const budgetPercent = hasBudget
    ? Math.min(100, Math.round((monthExpense / financeSummary.budgetLimit) * 100))
    : 0;

  const priorityRank = { high: 0, medium: 1, low: 2 };
  const baseTasks = taskFilter === 'pending'
    ? pendingTasks
    : (taskFilter === 'high' ? pendingTasks.filter(t => t.priority === 'high') : tasks);
  const filteredTasks = [...baseTasks].sort((a, b) => {
    const doneDiff = Number(isTaskDone(a)) - Number(isTaskDone(b));
    if (doneDiff !== 0) return doneDiff;
    const pDiff = (priorityRank[a.priority] ?? 3) - (priorityRank[b.priority] ?? 3);
    if (pDiff !== 0) return pDiff;
    const da = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
    const db = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
    return da - db;
  });
  const visibleTasks = filteredTasks.slice(0, showMoreTasks ? 25 : 6);
  const recentTxs = Array.isArray(financeSummary.recentTransactions) ? financeSummary.recentTransactions.slice(0, 6) : [];
  const recentMeetings = Array.isArray(meetings) ? meetings.slice(0, 3) : [];
  const todayLabel = new Date().toLocaleDateString('es-CR', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="space-y-4 animate-fade-in pb-8">
      {/* 1. CABECERA COMPACTA DE 1 FILA */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">Centro de Mando</h2>
          <p className="text-xs text-slate-400 capitalize">{todayLabel} · Resumen operativo</p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onStartRecording}
            className="h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white shadow-sm transition-all active:scale-95 cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span>Grabar</span>
          </button>
          <button
            type="button"
            onClick={onNewNote}
            className="h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.09] text-slate-100 transition-all active:scale-95 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>Nota</span>
          </button>
          <button
            type="button"
            onClick={onOpenAssistant}
            className="h-8 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-200 transition-all active:scale-95 cursor-pointer"
          >
            <Brain className="w-3.5 h-3.5 shrink-0" />
            <span>Consultar IA</span>
          </button>
        </div>
      </div>

      {/* 2. FILA DE 4 KPIs COMPACTOS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate && onNavigate('finance')}
          className="text-left p-3.5 rounded-2xl bg-slate-900/75 hover:bg-slate-900 border border-white/[0.08] hover:border-white/[0.15] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Saldo disponible</span>
            <Wallet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          </div>
          <div className="text-lg font-bold text-white tabular-nums mt-1 truncate">
            ₡{liquidCRC.toLocaleString('es-CR', { minimumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-slate-400 font-mono mt-0.5 truncate">
            ${balanceUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate && onNavigate('finance')}
          className="text-left p-3.5 rounded-2xl bg-slate-900/75 hover:bg-slate-900 border border-white/[0.08] hover:border-white/[0.15] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Gasto del mes</span>
            <TrendingDown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          </div>
          <div className="text-lg font-bold text-white tabular-nums mt-1 truncate">
            ₡{monthExpense.toLocaleString('es-CR', { minimumFractionDigits: 2 })}
          </div>
          {hasBudget ? (
            <div className="mt-1 space-y-1">
              <div className="text-[11px] text-slate-400 truncate">
                {budgetPercent}% de ₡{Number(financeSummary.budgetLimit || 0).toLocaleString('es-CR')}
              </div>
              <div className="w-full bg-slate-800 h-1 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${budgetPercent > 85 ? 'bg-rose-500' : 'bg-emerald-400'}`}
                  style={{ width: `${budgetPercent}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="text-[11px] text-slate-400 font-mono mt-0.5 truncate">
              Ingresos: ₡{monthIncome.toLocaleString('es-CR')}
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={() => document.getElementById('cc-tasks-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}
          className="text-left p-3.5 rounded-2xl bg-slate-900/75 hover:bg-slate-900 border border-white/[0.08] hover:border-white/[0.15] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Tareas pendientes</span>
            <CheckSquare className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          </div>
          <div className="text-lg font-bold text-white tabular-nums mt-1">
            {pendingTasks.length}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 truncate">
            {highPriorityCount} de prioridad alta
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate && onNavigate('meetings')}
          className="text-left p-3.5 rounded-2xl bg-slate-900/75 hover:bg-slate-900 border border-white/[0.08] hover:border-white/[0.15] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Reuniones</span>
            <FileText className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          </div>
          <div className="text-lg font-bold text-white tabular-nums mt-1">
            {meetings.length}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 truncate">
            {pendingActionsCount} acuerdos pendientes
          </div>
        </button>
      </div>

      {/* 3. REJILLA PRINCIPAL COMPACTA (5 Cols Finanzas + 7 Cols Tareas & Reuniones) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">

        {/* COLUMNA IZQUIERDA: FINANZAS (5 Cols) */}
        <div className="lg:col-span-5 rounded-2xl bg-slate-900/75 border border-white/[0.08] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">Finanzas</h3>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleOpenSinpeModal('gasto')}
                className="h-7 px-2.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-200 text-[11px] font-semibold cursor-pointer transition-all"
                title="Registrar transferencia SINPE Móvil"
              >
                SINPE
              </button>
              <button
                type="button"
                onClick={() => handleOpenAddTxModal('gasto', false)}
                className="h-7 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-all"
              >
                <Plus className="w-3 h-3" />
                <span>Mov.</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate && onNavigate('finance')}
                className="h-7 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer transition-all"
              >
                <span>Ver todo</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {recentTxs.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">Sin movimientos recientes.</p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {recentTxs.map(tx => {
                const isUSD = (tx.currency || '').toUpperCase() === 'USD';
                const symbol = isUSD ? '$' : '₡';
                const formattedAmt = Number(tx.amount || 0).toLocaleString(isUSD ? 'en-US' : 'es-CR', { minimumFractionDigits: 2 });
                const formattedDate = (() => {
                  if (!tx.date) return '';
                  try {
                    const d = new Date(tx.date);
                    if (isNaN(d.getTime())) return tx.date;
                    return d.toLocaleDateString('es-CR', { day: '2-digit', month: 'short' });
                  } catch (_) {
                    return tx.date;
                  }
                })();
                const isIncome = tx.type === 'ingreso' || tx.type === 'income';

                return (
                  <div key={tx.id} className="py-2 flex items-center justify-between gap-2 group">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                        isIncome ? 'bg-emerald-500/15 text-emerald-400' : 'bg-white/[0.05] text-slate-400'
                      }`}>
                        {isIncome ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-200 truncate">
                          {tx.note || tx.category || 'Movimiento'}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">
                          {tx.category || 'Varios'}{formattedDate ? ` · ${formattedDate}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`tabular-nums text-xs font-semibold ${isIncome ? 'text-emerald-400' : 'text-slate-200'}`}>
                        {isIncome ? '+' : '-'}{symbol}{formattedAmt}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteTx(tx.id);
                        }}
                        className="p-1 rounded-md text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 transition-all cursor-pointer"
                        title="Eliminar este movimiento"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* COLUMNA DERECHA: TAREAS + REUNIONES RECIENTES (7 Cols) */}
        <div className="lg:col-span-7 space-y-4">
          {/* PANEL TAREAS */}
          <div id="cc-tasks-panel" className="rounded-2xl bg-slate-900/75 border border-white/[0.08] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h3 className="text-sm font-bold text-white">Tareas</h3>
                <div className="inline-flex items-center bg-slate-950/70 p-0.5 rounded-lg border border-white/[0.06] text-[11px]">
                  {[
                    { id: 'pending', label: 'Pendientes' },
                    { id: 'high', label: 'Alta' },
                    { id: 'all', label: 'Todas' }
                  ].map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => { setTaskFilter(tab.id); setShowMoreTasks(false); }}
                      className={`px-2 py-0.5 rounded-md font-semibold transition-all cursor-pointer ${
                        taskFilter === tab.id
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowAddTaskModal(true)}
                className="h-7 px-2.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-all"
              >
                <Plus className="w-3 h-3" />
                <span>Tarea</span>
              </button>
            </div>

            {visibleTasks.length === 0 ? (
              <p className="text-xs text-slate-500 py-5 text-center">No hay tareas en esta vista.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {visibleTasks.map(t => {
                  const isDone = isTaskDone(t);
                  const dotColor = t.priority === 'high' ? 'bg-rose-400' : t.priority === 'medium' ? 'bg-amber-400' : 'bg-slate-500';
                  const priLabel = t.priority === 'high' ? 'Alta' : t.priority === 'medium' ? 'Media' : 'Baja';

                  return (
                    <div
                      key={t.id}
                      onClick={() => setEditingTask(t)}
                      className={`py-2 flex items-center justify-between gap-2 group cursor-pointer ${
                        isDone ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => toggleTask(e, t.id)}
                          className={`w-4 h-4 rounded border flex items-center justify-center transition-all shrink-0 cursor-pointer ${
                            isDone ? 'bg-indigo-600 border-indigo-500 text-white' : 'border-slate-600 bg-slate-950 hover:border-slate-400'
                          }`}
                        >
                          {isDone && <CheckCircle2 className="w-3 h-3" />}
                        </button>
                        <div className="min-w-0">
                          <p className={`text-xs font-medium truncate ${isDone ? 'line-through text-slate-500' : 'text-slate-200'}`}>
                            {t.title}
                          </p>
                          {(t.dueDate || t.notes) && (
                            <div className="flex items-center gap-1.5 text-[10px] text-slate-500 truncate">
                              {t.dueDate && (
                                <span className="inline-flex items-center gap-1 font-mono shrink-0">
                                  <Calendar className="w-2.5 h-2.5" />
                                  {new Date(t.dueDate).toLocaleDateString('es-CR', { month: 'short', day: 'numeric' })}
                                </span>
                              )}
                              {t.notes && <span className="truncate">· {t.notes}</span>}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.07] text-[10px] font-medium text-slate-300">
                          <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                          {priLabel}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setEditingTask(t); }}
                          title="Editar tarea"
                          className="p-1 text-slate-400 hover:text-indigo-300 rounded-md hover:bg-white/[0.06] opacity-0 group-hover:opacity-100 transition-all"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleDeleteTask(t.id); }}
                          title="Eliminar tarea"
                          className="p-1 text-slate-400 hover:text-rose-400 rounded-md hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 transition-all"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {filteredTasks.length > 6 && (
              <div className="pt-1 border-t border-white/[0.06] flex justify-center">
                <button
                  type="button"
                  onClick={() => setShowMoreTasks(v => !v)}
                  className="text-[11px] font-semibold text-indigo-300 hover:text-indigo-200 py-1 cursor-pointer transition-colors"
                >
                  {showMoreTasks
                    ? 'Mostrar menos'
                    : `Ver ${Math.min(25, filteredTasks.length) - 6} más (${filteredTasks.length} en total)`}
                </button>
              </div>
            )}
          </div>

          {/* PANEL REUNIONES RECIENTES */}
          <div className="rounded-2xl bg-slate-900/75 border border-white/[0.08] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white">Reuniones recientes</h3>
              <button
                type="button"
                onClick={() => onNavigate && onNavigate('meetings')}
                className="h-7 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.05] text-[11px] font-semibold inline-flex items-center gap-0.5 cursor-pointer transition-all"
              >
                <span>Ver todas</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {recentMeetings.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">Aún no hay reuniones grabadas.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {recentMeetings.map(m => {
                  const matCount = Array.isArray(m.supportMaterials) ? m.supportMaterials.length : 0;
                  return (
                    <div
                      key={m.id}
                      onClick={() => onNavigate && onNavigate('meetings')}
                      className="py-2 flex items-start justify-between gap-3 cursor-pointer hover:bg-white/[0.03] -mx-2 px-2 rounded-lg transition-colors"
                    >
                      <div className="min-w-0">
                        <h4 className="text-xs font-semibold text-slate-200 truncate">{m.title || 'Reunión sin título'}</h4>
                        <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                          {m.summary || 'Minuta lista con acuerdos y puntos de seguimiento.'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 pt-0.5">
                        {matCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-amber-300 font-semibold px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">
                            <Paperclip className="w-2.5 h-2.5" />
                            {matCount}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500 font-mono">
                          {new Date(m.createdAt || Date.now()).toLocaleDateString('es-CR', { day: '2-digit', month: 'short' })}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

      </div>

      {/* MODAL REGISTRO RÁPIDO DE MOVIMIENTO FINANCIERO Y SINPE MÓVIL */}
      {showAddTxModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
          <div className="bg-slate-900 border border-white/15 rounded-3xl p-6 w-full max-w-lg shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <span className="text-xl">{newTx.isSinpe ? '📲' : '💳'}</span>
                <div>
                  <h3 className="text-base font-bold text-white leading-tight">
                    {newTx.isSinpe ? 'Registrar Transferencia SINPE Móvil' : 'Nuevo Movimiento Financiero'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {newTx.isSinpe ? 'Conciliación directa e inmediata para Costa Rica' : 'Registro contable en cuenta bancaria'}
                  </p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowAddTxModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* SELECTOR DE MODO: GENERAL vs SINPE MÓVIL */}
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950/80 rounded-2xl border border-white/10 text-xs">
              <button
                type="button"
                onClick={() => setNewTx(prev => ({
                  ...prev,
                  isSinpe: false,
                  category: prev.type === 'ingreso' ? 'Honorarios Profesionales' : 'Gasolina y Transporte'
                }))}
                className={`flex items-center justify-center gap-2 py-2 rounded-xl font-semibold transition-all ${
                  !newTx.isSinpe
                    ? 'bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-md font-bold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>General / Tarjeta</span>
              </button>

              <button
                type="button"
                onClick={() => setNewTx(prev => ({
                  ...prev,
                  isSinpe: true,
                  currency: 'CRC',
                  category: prev.type === 'ingreso' ? 'Transferencias Recibidas' : 'Varios'
                }))}
                className={`flex items-center justify-center gap-2 py-2 rounded-xl font-semibold transition-all ${
                  newTx.isSinpe
                    ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 text-white shadow-md font-bold border border-emerald-400/40'
                    : 'text-slate-400 hover:text-emerald-400'
                }`}
              >
                <span className="text-sm">📲</span>
                <span>SINPE Móvil</span>
              </button>
            </div>

            <form onSubmit={handleSaveTx} className="space-y-3.5 text-xs">
              {newTx.isSinpe ? (
                <>
                  {/* SENTIDO DEL SINPE */}
                  <div>
                    <label className="text-slate-300 block mb-1 font-medium">Dirección de la Transferencia</label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setNewTx(prev => ({ ...prev, type: 'gasto', category: 'Varios' }))}
                        className={`p-2.5 rounded-xl border flex items-center justify-center gap-2 transition-all font-semibold ${
                          newTx.type === 'gasto'
                            ? 'bg-rose-950/40 border-rose-500/50 text-rose-300 shadow-md ring-1 ring-rose-500/30'
                            : 'bg-slate-950/60 border-white/5 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <ArrowDownRight className="w-4 h-4 text-rose-400" />
                        <span>SINPE Enviado (Gasto)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setNewTx(prev => ({ ...prev, type: 'ingreso', category: 'Transferencias Recibidas' }))}
                        className={`p-2.5 rounded-xl border flex items-center justify-center gap-2 transition-all font-semibold ${
                          newTx.type === 'ingreso'
                            ? 'bg-emerald-950/40 border-emerald-500/50 text-emerald-300 shadow-md ring-1 ring-emerald-500/30'
                            : 'bg-slate-950/60 border-white/5 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <ArrowUpRight className="w-4 h-4 text-emerald-400" />
                        <span>SINPE Recibido (Ingreso)</span>
                      </button>
                    </div>
                  </div>

                  {/* CUENTA BANCARIA */}
                  <div>
                    <label className="text-slate-300 block mb-1 font-medium">Cuenta Bancaria (Costa Rica)</label>
                    <select
                      value={newTx.accountId}
                      onChange={(e) => setNewTx(prev => ({ ...prev, accountId: e.target.value }))}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-white/10 text-white font-medium focus:border-emerald-500"
                    >
                      {(financeSummary.accounts || []).map(acc => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} — {acc.entity} ({acc.type === 'credito' ? 'Crédito' : (acc.type === 'efectivo' ? 'Efectivo' : 'Débito')})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* CONTACTO / TELÉFONO */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-slate-300 block mb-1 font-medium">
                        {newTx.type === 'ingreso' ? 'Remitente / Persona que pagó' : 'Destinatario / Persona a pagar'}
                      </label>
                      <input
                        type="text"
                        value={newTx.sinpeContact}
                        onChange={(e) => setNewTx(prev => ({ ...prev, sinpeContact: e.target.value }))}
                        placeholder="ej. Juan Pérez, Soda, Taller"
                        className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-white/10 text-white focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="text-slate-300 block mb-1 font-medium">Teléfono SINPE (opcional)</label>
                      <input
                        type="text"
                        value={newTx.sinpePhone}
                        onChange={(e) => setNewTx(prev => ({ ...prev, sinpePhone: e.target.value }))}
                        placeholder="ej. 8888-8888"
                        className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-white/10 text-white font-mono focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  {/* DETALLE / MOTIVO */}
                  <div>
                    <label className="text-slate-300 block mb-1 font-medium">Motivo o Pase de SINPE</label>
                    <input
                      type="text"
                      required
                      value={newTx.sinpeDetail}
                      onChange={(e) => setNewTx(prev => ({ ...prev, sinpeDetail: e.target.value, note: e.target.value }))}
                      placeholder="ej. Almuerzo, Gasolina, Cuota compartida"
                      className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-white/10 text-white focus:border-emerald-500"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-slate-300 block mb-1 font-medium">Tipo</label>
                      <select
                        value={newTx.type}
                        onChange={(e) => setNewTx(prev => ({ ...prev, type: e.target.value }))}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white"
                      >
                        <option value="gasto">Gasto</option>
                        <option value="ingreso">Ingreso</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-slate-300 block mb-1 font-medium">Cuenta / Recurso</label>
                      <select
                        value={newTx.accountId}
                        onChange={(e) => setNewTx(prev => ({ ...prev, accountId: e.target.value }))}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white"
                      >
                        {(financeSummary.accounts || []).map(acc => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} ({acc.type === 'efectivo' ? 'Efectivo' : acc.entity})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="text-slate-300 block mb-1 font-medium">Categoría</label>
                    <select
                      value={newTx.category}
                      onChange={(e) => setNewTx(prev => ({ ...prev, category: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white"
                    >
                      <option value="Gasolina y Transporte">Gasolina y Transporte</option>
                      <option value="Alimentación y Reuniones">Alimentación y Reuniones</option>
                      <option value="Servicios y Software">Servicios y Software</option>
                      <option value="Honorarios Profesionales">Honorarios Profesionales</option>
                      <option value="Transferencias Recibidas">Transferencias Recibidas</option>
                      <option value="Varios">Varios</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-slate-300 block mb-1 font-medium">Detalle o Comercio</label>
                    <input
                      type="text"
                      required
                      value={newTx.note}
                      onChange={(e) => setNewTx(prev => ({ ...prev, note: e.target.value }))}
                      placeholder="ej. Súper, Gasolina, Pago de Servicios"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white"
                    />
                  </div>
                </>
              )}

              {/* MONTO Y FECHA */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-slate-300 font-medium">Monto</label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setNewTx(prev => ({ ...prev, currency: 'CRC' }))}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                          newTx.currency === 'CRC'
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        CRC (₡)
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewTx(prev => ({ ...prev, currency: 'USD' }))}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                          newTx.currency === 'USD'
                            ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        USD ($)
                      </button>
                    </div>
                  </div>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-slate-400 font-mono font-bold text-sm">
                      {newTx.currency === 'USD' ? '$' : '₡'}
                    </span>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={newTx.amount}
                      onChange={(e) => setNewTx(prev => ({ ...prev, amount: e.target.value }))}
                      placeholder={newTx.currency === 'USD' ? '0.00' : '0'}
                      className="w-full pl-7 pr-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white font-mono text-base font-bold focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-slate-300 block mb-1 font-medium">Fecha</label>
                  <input
                    type="date"
                    required
                    value={newTx.date}
                    onChange={(e) => setNewTx(prev => ({ ...prev, date: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-white/10 text-white"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddTxModal(false)}
                  className="px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className={`px-4 py-2 rounded-xl text-xs font-bold text-white transition-all shadow-md active:scale-95 flex items-center gap-1.5 ${
                    newTx.isSinpe
                      ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 shadow-emerald-600/30'
                      : 'bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500'
                  }`}
                >
                  {newTx.isSinpe ? (
                    <>
                      <span>📲</span>
                      <span>Registrar SINPE Móvil</span>
                    </>
                  ) : (
                    <span>Guardar Movimiento</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL NUEVA TAREA */}
      {showAddTaskModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-700 rounded-3xl p-6 w-full max-w-sm shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckSquare className="w-5 h-5 text-indigo-400" />
                <h3 className="text-base font-bold text-white">Nueva Tarea</h3>
              </div>
              <button 
                type="button" 
                onClick={() => setShowAddTaskModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateTask} className="space-y-3">
              <div>
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Título de la Tarea *</label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="Ej. Revisar informe con el equipo..."
                  value={newTaskTitle}
                  onChange={e => setNewTaskTitle(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-white text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Fecha Límite</label>
                  <input
                    type="date"
                    value={newTaskDueDate}
                    onChange={e => setNewTaskDueDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Prioridad</label>
                  <div className="flex rounded-xl bg-slate-950 p-0.5 border border-slate-800 gap-0.5">
                    {['low', 'medium', 'high'].map(p => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setNewTaskPriority(p)}
                        className={`flex-1 py-1 rounded-lg text-[10px] font-bold uppercase transition-all ${
                          newTaskPriority === p ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {p === 'low' ? 'Baja' : p === 'medium' ? 'Media' : 'Alta'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Detalles / Notas</label>
                <textarea
                  rows={2}
                  placeholder="Notas adicionales o contexto..."
                  value={newTaskNotes}
                  onChange={e => setNewTaskNotes(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs focus:border-indigo-500 focus:outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddTaskModal(false)}
                  className="px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg"
                >
                  Crear Tarea
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL EDITAR TAREA */}
      {editingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-700 rounded-3xl p-6 w-full max-w-sm shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Edit3 className="w-5 h-5 text-indigo-400" />
                <h3 className="text-base font-bold text-white">Editar Tarea</h3>
              </div>
              <button 
                type="button" 
                onClick={() => setEditingTask(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateTask} className="space-y-3">
              <div>
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Título de la Tarea *</label>
                <input
                  type="text"
                  required
                  value={editingTask.title || ''}
                  onChange={e => setEditingTask({ ...editingTask, title: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-white text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Fecha Límite</label>
                  <input
                    type="date"
                    value={editingTask.dueDate ? editingTask.dueDate.slice(0, 10) : (editingTask.due_date ? editingTask.due_date.slice(0, 10) : '')}
                    onChange={e => setEditingTask({ ...editingTask, dueDate: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Prioridad</label>
                  <div className="flex rounded-xl bg-slate-950 p-0.5 border border-slate-800 gap-0.5">
                    {['low', 'medium', 'high'].map(p => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setEditingTask({ ...editingTask, priority: p })}
                        className={`flex-1 py-1 rounded-lg text-[10px] font-bold uppercase transition-all ${
                          editingTask.priority === p ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {p === 'low' ? 'Baja' : p === 'medium' ? 'Media' : 'Alta'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Estado</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingTask({ ...editingTask, status: 'pending' })}
                    className={`py-1.5 rounded-xl text-xs font-bold transition-all border ${
                      editingTask.status !== 'completed' ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-slate-950 text-slate-500 border-slate-800'
                    }`}
                  >
                    ⏳ Pendiente
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingTask({ ...editingTask, status: 'completed' })}
                    className={`py-1.5 rounded-xl text-xs font-bold transition-all border ${
                      editingTask.status === 'completed' ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' : 'bg-slate-950 text-slate-500 border-slate-800'
                    }`}
                  >
                    ✅ Completada
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Detalles / Notas</label>
                <textarea
                  rows={2}
                  placeholder="Notas adicionales o contexto..."
                  value={editingTask.notes || ''}
                  onChange={e => setEditingTask({ ...editingTask, notes: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs focus:border-indigo-500 focus:outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleDeleteTask(editingTask.id)}
                  className="px-3 py-2 rounded-xl text-xs text-rose-400 hover:bg-rose-500/20 border border-rose-500/30 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Eliminar</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingTask(null)}
                    className="px-3 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg"
                  >
                    Guardar
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
