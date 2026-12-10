import React from 'react';
import { createClassNames } from '../../../utils/cx';
import styles from '../Messages.module.css';
import type { MessageRowProps } from './MessageRowProps';

const cx = createClassNames(styles);

export const GroupMessageRow: React.FC<MessageRowProps> = ({
  id,
  isOwn,
  isHighlighted,
  hasReactions,
  children
}) => (
  <div
    data-message-id={id}
    className={cx(
      'message-row',
      'is-group-thread',
      hasReactions && 'has-message-reactions',
      isOwn && 'own',
      isOwn ? ['own', 'message-row-sent'] : 'message-row-received',
      isHighlighted && 'is-context-target'
    )}
  >
    <div className={cx('message-content', isOwn ? 'message-content-sent' : 'message-content-received')}>
      {children}
    </div>
  </div>
);
