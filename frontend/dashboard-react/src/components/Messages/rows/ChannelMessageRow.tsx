import React from 'react';
import { createClassNames } from '../../../utils/cx';
import styles from '../Messages.module.css';
import type { MessageRowProps } from './MessageRowProps';

const cx = createClassNames(styles);

interface ChannelMessageRowProps extends MessageRowProps {
  senderAvatar: string;
  senderInitials: string;
  senderName: string;
  senderRole: string;
  isBot?: boolean;
  timestamp: string;
}

export const ChannelMessageRow: React.FC<ChannelMessageRowProps> = ({
  id,
  isOwn,
  isHighlighted,
  hasReactions,
  senderAvatar,
  senderInitials,
  senderName,
  senderRole,
  isBot,
  timestamp,
  children
}) => (
  <div
    data-message-id={id}
    className={cx(
      'message-row',
      'is-channel-thread',
      hasReactions && 'has-message-reactions',
      isOwn && 'own',
      isOwn ? ['own', 'message-row-sent'] : 'message-row-received',
      isHighlighted && 'is-context-target'
    )}
  >
    <div className={cx('channel-message-header')}>
      <span className={cx('message-row-avatar', 'received', isBot && 'message-row-avatar-bot')}>
        {senderAvatar ? <img src={senderAvatar} alt="" /> : senderInitials}
      </span>
      <div className={cx('channel-message-identity')}>
        <strong className={cx('channel-message-name')}>{senderName}</strong>
        <div className={cx('channel-message-details')}>
          {senderRole && <span>{senderRole}</span>}
          {senderRole && <span aria-hidden="true">·</span>}
          <time>{timestamp}</time>
        </div>
      </div>
    </div>
    <div className={cx('message-content', isOwn ? 'message-content-sent' : 'message-content-received')}>
      {children}
    </div>
  </div>
);
