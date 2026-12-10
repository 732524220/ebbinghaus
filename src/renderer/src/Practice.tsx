// 今日单词练习：把今天新录入的单词当天再过一遍三关
// 练习不写复习历史、不改间隔，明天照常进入正式复习。
import { useCallback, useEffect, useState } from "react";
import type { Grade, Item } from "../../lib/types.ts";
import { WordCard } from "./WordCard";

export function Practice() {
  const [items, setItems] = useState<Item[]>([]);
  // 当前这一轮要练的单词；可能是全部，也可能只是上一轮的错题
  const [queue, setQueue] = useState<Item[]>([]);
  const [index, setIndex] = useState(0);
  const [wrongItems, setWrongItems] = useState<Item[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async (restartSession = false) => {
    const list = await window.ebbinghaus.listTodayWords();
    setItems(list);
    setLoaded(true);
    if (restartSession) {
      // 重新打开窗口时从完整列表开始，不沿用上次的进度
      setQueue(list);
      setIndex(0);
      setWrongItems([]);
    } else {
      // 录入新词时只更新总数，不打断正在进行的这一轮
      setQueue((current) => (current.length === 0 ? list : current));
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    // 录入窗保存新词后也能刷新到这里
    const offItems = window.ebbinghaus.onItemsChanged(() => void refresh(false));
    // 窗口重新打开时重置本轮进度
    const offReset = window.ebbinghaus.onReset(() => void refresh(true));
    return () => {
      offItems();
      offReset();
    };
  }, [refresh]);

  async function finish(item: Item, grade: Grade): Promise<void> {
    if (grade !== "remembered") {
      setWrongItems((current) =>
        current.some((entry) => entry.id === item.id) ? current : [...current, item],
      );
    }
    setIndex((current) => current + 1);
  }

  /** 开始新一轮：传全部单词就重练全部，传错题就只练错题 */
  function restart(subset: Item[]): void {
    setQueue(subset);
    setIndex(0);
    setWrongItems([]);
  }

  const current = queue[index];
  const isFullRound = queue.length === items.length;

  return (
    <div className="panel review">
      <header className="drag-region review-header">
        <div>
          <h1 className="panel-title">今日单词练习</h1>
          <p className="panel-hint">
            {queue.length === 0
              ? "今天还没有新录入的单词"
              : `${Math.min(index + 1, queue.length)} / ${queue.length}`}
          </p>
        </div>
        <div className="header-actions">
          <button
            className="icon-button no-drag"
            aria-label="关闭"
            onClick={() => window.ebbinghaus.hideWindow()}
          >
            ×
          </button>
        </div>
      </header>

      {!loaded ? null : queue.length === 0 ? (
        <div className="empty">
          <p>今天还没有新录入的单词。</p>
          <button className="primary-button no-drag" onClick={() => window.ebbinghaus.openQuickAdd()}>
            去录单词
          </button>
        </div>
      ) : current ? (
        <div className="card-list">
          <p className="meta">练习只检查今天记没记住，不改变复习间隔；明天照常进入正式复习。</p>
          <WordCard key={current.id} item={current} practice onGrade={finish} />
        </div>
      ) : (
        <div className="empty">
          <p>
            {isFullRound ? "今天的" : "这一轮"} {queue.length} 个单词练完了
            {wrongItems.length > 0 ? `，${wrongItems.length} 个没答对。` : "，全对。"}
          </p>
          <p className="meta">这次练习没有改变复习间隔。</p>
          <div className="practice-actions">
            {wrongItems.length > 0 ? (
              <button
                className="primary-button no-drag"
                onClick={() => restart(wrongItems)}
              >
                只练错的 {wrongItems.length} 个
              </button>
            ) : null}
            <button
              className={`${wrongItems.length > 0 ? "reveal-button" : "primary-button"} no-drag`}
              onClick={() => restart(items)}
            >
              全部再练一遍
            </button>
            <button className="reveal-button no-drag" onClick={() => window.ebbinghaus.hideWindow()}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
