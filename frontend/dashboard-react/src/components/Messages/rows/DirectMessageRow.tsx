import React from 'react';
import { createClassNames } from '../../../utils/cx';
import styles from '../Messages.module.css';
import type { MessageRowProps } from './MessageRowProps';

const cx = createClassNames(styles);

interface DirectMessageRowProps extends MessageRowProps {
  senderAvatar: string;
  senderInitials: string;
}

export const DirectMessageRow: React.FC<DirectMessageRowProps> = ({
  id,
  isOwn,
  isHighlighted,
  hasReactions,
  senderAvatar,
  senderInitials,
  children
}) => (
  <div
    data-message-id={id}
    className={cx(
      'message-row',
      'is-direct-thread',
      hasReactions && 'has-message-reactions',
      isOwn && 'own',
      isOwn ? ['own', 'message-row-sent'] : 'message-row-received',
      isHighlighted && 'is-context-target'
    )}
  >
    {!isOwn && (
      <span className={cx('message-row-avatar', 'received')}>
        {senderAvatar ? <img src={senderAvatar} alt="" /> : senderInitials}
      </span>
    )}
    <div className={cx('message-content', isOwn ? 'message-content-sent' : 'message-content-received')}>
      {children}
    </div>
    {isOwn && (
      <span className={cx('message-row-avatar', 'sent')}>
        {senderAvatar ? <img src={senderAvatar} alt="" /> : senderInitials}
      </span>
    )}
  </div>
);
